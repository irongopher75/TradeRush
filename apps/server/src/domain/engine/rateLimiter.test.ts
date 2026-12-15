import { describe, expect, it } from "vitest";
import { RateLimiter } from "./rateLimiter.js";

describe("RateLimiter", () => {
  it("allows the burst, then refuses until the oldest take leaves the window", () => {
    const limiter = new RateLimiter(5, 2000);
    for (let i = 0; i < 5; i++) expect(limiter.tryTake("a", i * 100)).toBe(true);
    expect(limiter.tryTake("a", 500)).toBe(false);
    expect(limiter.tryTake("a", 1999)).toBe(false);
    expect(limiter.tryTake("a", 2000)).toBe(true);
    expect(limiter.tryTake("a", 2000)).toBe(false);
  });

  it("does not count a refused take, so waiting out the window always works", () => {
    const limiter = new RateLimiter(2, 1000);
    limiter.tryTake("a", 0);
    limiter.tryTake("a", 0);
    for (let t = 1; t < 1000; t += 100) expect(limiter.tryTake("a", t)).toBe(false);
    expect(limiter.tryTake("a", 1000)).toBe(true);
  });

  it("keeps each key apart", () => {
    const limiter = new RateLimiter(1, 1000);
    expect(limiter.tryTake("a", 0)).toBe(true);
    expect(limiter.tryTake("b", 0)).toBe(true);
    expect(limiter.tryTake("a", 1)).toBe(false);
  });

  it("holds a steady 2 orders a second without a refusal", () => {
    const limiter = new RateLimiter(5, 2000);
    for (let t = 0; t < 60_000; t += 500) expect(limiter.tryTake("a", t)).toBe(true);
  });
});

describe("RateLimiter failure counting", () => {
  it("fills only on recorded takes, and empties as they age out", () => {
    const limiter = new RateLimiter(2, 1000);
    expect(limiter.isFull("a", 0)).toBe(false);
    limiter.record("a", 0);
    limiter.record("a", 10);
    expect(limiter.isFull("a", 500)).toBe(true);
    expect(limiter.isFull("b", 500)).toBe(false);
    expect(limiter.isFull("a", 1005)).toBe(false);
  });
});
