/** The first wait before a failed write is tried again; each failure doubles it, up to the cap. */
const RETRY_FIRST_MS = 200;
const RETRY_CAP_MS = 5000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Saves writes with one writer, strictly first in first out, since each may depend on the ones
 * before it. A failed write is tried again, with backoff, until it is saved: never skipped, never
 * overtaken. Writes keep being accepted meanwhile.
 */
export class WriteQueue<T> {
  private waiting: T[] = [];
  private writing = false;
  private idle: (() => void)[] = [];

  constructor(private write: (entry: T) => Promise<void>) {}

  /** Writes not yet saved, including the one being written. */
  get size(): number {
    return this.waiting.length;
  }

  push(entry: T): void {
    this.waiting.push(entry);
    if (!this.writing) void this.run();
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
      for (let wait = RETRY_FIRST_MS; ; wait = Math.min(wait * 2, RETRY_CAP_MS)) {
        try {
          await this.write(this.waiting[0]!);
          break;
        } catch (error) {
          // The message only: a write's contents stay out of the log.
          console.error(
            `Saving failed, retrying in ${wait}ms with ${this.size} writes waiting: ${(error as Error).message}`,
          );
          await sleep(wait);
        }
      }
      this.waiting.shift();
    }
    // Set in the same step that found the queue empty, so a push never finds it falsely busy.
    this.writing = false;
    this.idle.splice(0).forEach((resolve) => resolve());
  }
}
