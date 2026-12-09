import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WriteQueue } from "../../services/writeQueue.js";

/** A write that waits until released, recording the order writes start in. */
function gated() {
  const started: string[] = [];
  const release: (() => void)[] = [];
  const write = vi.fn((entry: string) => {
    started.push(entry);
    return new Promise<void>((resolve) => release.push(resolve));
  });
  return { write, started, releaseNext: () => release.shift()?.() };
}

describe("WriteQueue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("writes one at a time, first in first out", async () => {
    const { write, started, releaseNext } = gated();
    const queue = new WriteQueue(write);
    queue.push("a");
    queue.push("b");
    queue.push("c");

    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(["a"]);
    for (const next of [["a", "b"], ["a", "b", "c"]]) {
      releaseNext();
      await vi.advanceTimersByTimeAsync(0);
      expect(started).toEqual(next);
    }
    releaseNext();
    await queue.flush();
    expect(queue.size).toBe(0);
  });

  it("retries a failed write with growing waits, logging how many are waiting, and keeps order", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const attempts: [string, number][] = [];
    let failures = 7;
    const queue = new WriteQueue(async (entry: string) => {
      attempts.push([entry, Date.now()]);
      if (entry === "a" && failures-- > 0) throw new Error("database down");
    });
    queue.push("a");
    queue.push("b");

    await vi.advanceTimersByTimeAsync(60_000);

    expect(attempts.map(([entry]) => entry)).toEqual([..."aaaaaaaa", "b"]);
    const gaps = attempts.slice(1, 8).map(([, at], i) => at - attempts[i]![1]);
    expect(gaps).toEqual([200, 400, 800, 1600, 3200, 5000, 5000]);
    expect(logged).toHaveBeenCalledTimes(7);
    expect(String(logged.mock.calls[0])).toContain("2 writes waiting");
    expect(String(logged.mock.calls[0])).toContain("database down");
    expect(queue.size).toBe(0);
  });

  it("takes new writes while one is failing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let down = true;
    const saved: string[] = [];
    const queue = new WriteQueue(async (entry: string) => {
      if (down) throw new Error("database down");
      saved.push(entry);
    });
    queue.push("a");
    await vi.advanceTimersByTimeAsync(1000);
    queue.push("b");
    expect(queue.size).toBe(2);

    down = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(saved).toEqual(["a", "b"]);
  });

  it("resolves a flush at once when nothing is waiting", async () => {
    await expect(new WriteQueue(async () => undefined).flush()).resolves.toBeUndefined();
  });

  it("drains on shutdown, or says how many writes it could not save in time", async () => {
    const { write, releaseNext } = gated();
    const queue = new WriteQueue(write);
    queue.push("a");
    const drained = queue.drain(20_000);
    await vi.advanceTimersByTimeAsync(100);
    releaseNext();
    expect(await drained).toBe(0);

    queue.push("b");
    queue.push("c");
    const stuck = queue.drain(20_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await stuck).toBe(2);
  });
});

describe("WriteQueue keys", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("counts unsaved writes per key, estimates the wait, and reports a key once all its writes are saved", async () => {
    const { write, releaseNext } = gated();
    const saved: string[] = [];
    const queue = new WriteQueue(write);
    queue.onSaved = (key) => saved.push(key);
    queue.push("a", ["me:x", "them:x"]);
    queue.push("b", ["me:y"]);
    queue.push("c", ["me:x"]);

    // Writes up to and including each key's last, at the starting estimate of 200ms each.
    expect([queue.waitMs("me:x"), queue.waitMs("them:x"), queue.waitMs("me:y"), queue.waitMs("no:z")])
      .toEqual([600, 200, 400, 0]);

    await vi.advanceTimersByTimeAsync(100);
    releaseNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toEqual(["them:x"]);
    expect(queue.waitMs("them:x")).toBe(0);
    // One write took 100ms, which pulls the estimate down.
    expect(queue.waitMs("me:x")).toBeLessThan(400);
    expect(queue.waitMs("me:x")).toBeGreaterThan(0);

    releaseNext();
    await vi.advanceTimersByTimeAsync(0);
    releaseNext();
    await queue.flush();
    expect(saved).toEqual(["them:x", "me:y", "me:x"]);
    expect(queue.waitMs("me:x")).toBe(0);
  });

  it("never reports 0 while a write for the key waits, however fast writes have been", async () => {
    const { write, releaseNext } = gated();
    const queue = new WriteQueue(write);
    // Writes saved at once pull the estimate of one write's time towards 0.
    for (let i = 0; i < 60; i++) {
      queue.push("fast", ["k"]);
      await vi.advanceTimersByTimeAsync(0);
      releaseNext();
      await vi.advanceTimersByTimeAsync(0);
    }
    queue.push("held", ["k"]);
    expect(queue.waitMs("k")).toBeGreaterThanOrEqual(1);
    releaseNext();
    await queue.flush();
    expect(queue.waitMs("k")).toBe(0);
  });
});

describe("WriteQueue when a write hangs or fails oddly", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("gives up on an attempt with no answer after 10s, warns of it from 5s, and tries again", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let attempts = 0;
    const queue = new WriteQueue(() => (++attempts === 1 ? new Promise<void>(() => {}) : Promise.resolve()));
    queue.push("a");

    await vi.advanceTimersByTimeAsync(5000);
    expect(String(warned.mock.calls[0])).toContain("1 writes waiting");
    await vi.advanceTimersByTimeAsync(4999);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1 + 200);

    expect(attempts).toBe(2);
    expect(String(logged.mock.calls[0])).toMatch(/No answer within 10000ms/);
    await queue.flush();
    expect(queue.size).toBe(0);
  });

  it("survives a write that fails with something other than an Error", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let attempts = 0;
    const queue = new WriteQueue(async () => {
      attempts += 1;
      if (attempts === 1) throw undefined;
      if (attempts === 2) throw Object.create(null);
    });
    queue.push("a");

    await vi.advanceTimersByTimeAsync(1000);
    expect(attempts).toBe(3);
    expect(logged).toHaveBeenCalledTimes(2);
    expect(queue.size).toBe(0);
  });
});
