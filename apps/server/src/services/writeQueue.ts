/** The first wait before a failed write is tried again; each failure doubles it, up to the cap. */
const RETRY_FIRST_MS = 200;
const RETRY_CAP_MS = 5000;
/**
 * An attempt with no answer in this long is abandoned and tried again. The database ends the
 * statement on its side at the same point (statement_timeout, db/client.ts).
 */
export const ATTEMPT_TIMEOUT_MS = 10_000;
/** A write still unanswered after this long is logged while it waits. */
const SLOW_WRITE_MS = 5000;
/** The estimate of one write's time before any has been timed, and how fast it follows new ones. */
const FIRST_ESTIMATE_MS = 200;
const ESTIMATE_WEIGHT = 0.2;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Whatever was thrown, as text, without ever throwing itself. */
function reasonOf(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return "an unprintable error";
  }
}

/**
 * Saves writes with one writer, strictly first in first out, since each may depend on the ones
 * before it. Given a `batch`, writes that may join one are saved together with those waiting right
 * behind them, in one call that must save all or none; a retry passes exactly the same ones. A failed write is tried again, with backoff, until it is saved: never skipped, never
 * overtaken. Writes keep being accepted meanwhile.
 *
 * An abandoned attempt may still commit later. That is safe: an order's write does nothing if the
 * order is already saved, and two attempts racing to insert it cannot both commit (its id is
 * unique), so the queue only moves on once the order is saved exactly once. A cancel writes the
 * same values every time, and nothing later writes a cancelled order's row.
 *
 * Each write may name keys (an entity and a stock, say). The queue counts each key's unsaved writes,
 * estimates how long until they are saved, and calls `onSaved` when a key has none left.
 */
/** `write` saves several writes that all `joins`, in order and atomically, at most `size` of them. */
export interface Batch<T> {
  size: number;
  joins: (entry: T) => boolean;
  write: (entries: T[]) => Promise<void>;
}

export class WriteQueue<T> {
  private waiting: { entry: T; keys: string[] }[] = [];
  private writing = false;
  private idle: (() => void)[] = [];
  /** Writes ever pushed and ever saved, so a write's place is its number minus `saved`. */
  private pushed = 0;
  private saved = 0;
  /** By key: its unsaved writes and the number of the last one. */
  private keys = new Map<string, { count: number; last: number }>();
  private estimateMs = FIRST_ESTIMATE_MS;
  onSaved: (key: string) => void = () => undefined;

  constructor(
    private write: (entry: T) => Promise<void>,
    private batch?: Batch<T>,
  ) {}

  /** Writes not yet saved, including those being written. */
  get size(): number {
    return this.waiting.length;
  }

  push(entry: T, keys: string[] = []): void {
    this.pushed += 1;
    for (const key of new Set(keys)) {
      this.keys.set(key, { count: (this.keys.get(key)?.count ?? 0) + 1, last: this.pushed });
    }
    this.waiting.push({ entry, keys: [...new Set(keys)] });
    if (!this.writing) void this.run();
  }

  /** About how long until every write naming `key` is saved: 0 only when none is waiting, else at least 1. */
  waitMs(key: string): number {
    const pending = this.keys.get(key);
    return pending ? Math.max(1, Math.round((pending.last - this.saved) * this.estimateMs)) : 0;
  }

  /** Resolves once nothing is waiting. */
  flush(): Promise<void> {
    if (!this.writing) return Promise.resolve();
    return new Promise((resolve) => this.idle.push(resolve));
  }

  /** Waits up to `ms` for every write to be saved. Resolves to the number still unsaved. */
  async drain(ms: number): Promise<number> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.flush(), new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
    clearTimeout(timer);
    return this.size;
  }

  private async run(): Promise<void> {
    this.writing = true;
    while (this.waiting.length > 0) {
      const started = Date.now();
      // Chosen once: a retry must save the same writes, however many have arrived since.
      const entries = this.next();
      const save = () => (entries.length > 1 ? this.batch!.write(entries) : this.write(entries[0]!));
      for (let wait = RETRY_FIRST_MS; ; wait = Math.min(wait * 2, RETRY_CAP_MS)) {
        try {
          await this.attempt(save);
          break;
        } catch (error) {
          // The message only: a write's contents stay out of the log.
          console.error(
            `Saving failed, retrying in ${wait}ms with ${this.size} writes waiting: ${reasonOf(error)}`,
          );
          await sleep(wait);
        }
      }
      this.estimateMs += ((Date.now() - started) / entries.length - this.estimateMs) * ESTIMATE_WEIGHT;
      for (let done = 0; done < entries.length; done += 1) this.finish();
    }
    // Set in the same step that found the queue empty, so a push never finds it falsely busy.
    this.writing = false;
    this.idle.splice(0).forEach((resolve) => resolve());
  }

  /** The first waiting write, with those right behind it that can be saved with it. */
  private next(): T[] {
    const entries = [this.waiting[0]!.entry];
    const batch = this.batch;
    if (!batch?.joins(entries[0]!)) return entries;
    while (entries.length < batch.size) {
      const following = this.waiting[entries.length];
      if (!following || !batch.joins(following.entry)) break;
      entries.push(following.entry);
    }
    return entries;
  }

  /** Counts the first waiting write as saved. */
  private finish(): void {
    this.saved += 1;
    for (const key of this.waiting.shift()!.keys) {
      const pending = this.keys.get(key)!;
      if (--pending.count > 0) continue;
      this.keys.delete(key);
      // A listener's failure must never stop the saving.
      try {
        this.onSaved(key);
      } catch (error) {
        console.error(`Announcing a save failed: ${reasonOf(error)}`);
      }
    }
  }

  /** One try at a write, given up after ATTEMPT_TIMEOUT_MS. */
  private async attempt(save: () => Promise<void>): Promise<void> {
    const slow = setTimeout(
      () => console.warn(`A write has had no answer for ${SLOW_WRITE_MS}ms, with ${this.size} writes waiting.`),
      SLOW_WRITE_MS,
    );
    let abandon: NodeJS.Timeout | undefined;
    const expiry = new Promise<never>((_resolve, reject) => {
      abandon = setTimeout(() => reject(new Error(`No answer within ${ATTEMPT_TIMEOUT_MS}ms`)), ATTEMPT_TIMEOUT_MS);
    });
    try {
      await Promise.race([save(), expiry]);
    } finally {
      clearTimeout(slow);
      clearTimeout(abandon);
    }
  }
}
