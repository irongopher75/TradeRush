/**
 * At most `max` takes per key in any window of `windowMs`. A refused take is not counted, so
 * waiting out the window always works. Pure: the caller supplies the time.
 */
export class RateLimiter {
  private taken = new Map<string, number[]>();

  constructor(
    private max: number,
    private windowMs: number,
  ) {}

  tryTake(key: string, now: number): boolean {
    if (this.isFull(key, now)) return false;
    this.record(key, now);
    return true;
  }

  /** True when the key has used up its takes in the window. Counts nothing. */
  isFull(key: string, now: number): boolean {
    return this.recent(key, now).length >= this.max;
  }

  /** Counts one take, whether or not the key is full. */
  record(key: string, now: number): void {
    this.taken.set(key, [...this.recent(key, now), now]);
  }

  private recent(key: string, now: number): number[] {
    return (this.taken.get(key) ?? []).filter((at) => now - at < this.windowMs);
  }
}
