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
    const recent = (this.taken.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.max) {
      this.taken.set(key, recent);
      return false;
    }
    recent.push(now);
    this.taken.set(key, recent);
    return true;
  }
}
