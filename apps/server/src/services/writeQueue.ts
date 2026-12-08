/** The first wait before a failed write is tried again; each failure doubles it, up to the cap. */
const RETRY_FIRST_MS = 200;
const RETRY_CAP_MS = 5000;
/** The estimate of one write's time before any has been timed, and how fast it follows new ones. */
const FIRST_ESTIMATE_MS = 200;
const ESTIMATE_WEIGHT = 0.2;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Saves writes with one writer, strictly first in first out, since each may depend on the ones
 * before it. A failed write is tried again, with backoff, until it is saved: never skipped, never
 * overtaken. Writes keep being accepted meanwhile.
 *
 * Each write may name keys (an entity and a stock, say). The queue counts each key's unsaved writes,
 * estimates how long until they are saved, and calls `onSaved` when a key has none left.
 */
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

  constructor(private write: (entry: T) => Promise<void>) {}

  /** Writes not yet saved, including the one being written. */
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

  /** About how long until every write naming `key` is saved: 0 when none is waiting. */
  waitMs(key: string): number {
    const pending = this.keys.get(key);
    return pending ? Math.round((pending.last - this.saved) * this.estimateMs) : 0;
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
      for (let wait = RETRY_FIRST_MS; ; wait = Math.min(wait * 2, RETRY_CAP_MS)) {
        try {
          await this.write(this.waiting[0]!.entry);
          break;
        } catch (error) {
          // The message only: a write's contents stay out of the log.
          console.error(
            `Saving failed, retrying in ${wait}ms with ${this.size} writes waiting: ${(error as Error).message}`,
          );
          await sleep(wait);
        }
      }
      this.estimateMs += (Date.now() - started - this.estimateMs) * ESTIMATE_WEIGHT;
      this.saved += 1;
      for (const key of this.waiting.shift()!.keys) {
        const pending = this.keys.get(key)!;
        if (--pending.count > 0) continue;
        this.keys.delete(key);
        // A listener's failure must never stop the saving.
        try {
          this.onSaved(key);
        } catch (error) {
          console.error(`Announcing a save failed: ${(error as Error).message}`);
        }
      }
    }
    // Set in the same step that found the queue empty, so a push never finds it falsely busy.
    this.writing = false;
    this.idle.splice(0).forEach((resolve) => resolve());
  }
}
