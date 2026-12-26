import { describe, expect, it } from "vitest";
import { MAX_BLOCKS, blockSize, blocksFor } from "./blocks";

describe("blockSize", () => {
  it.each([
    [1, 1],
    [8, 1],
    [9, 2],
    [16, 2],
    [17, 5],
    [41, 10],
    [300, 50],
    [1200, 200],
  ])("draws a queue of %i shares with blocks of %i", (largest, size) => {
    expect(blockSize(largest)).toBe(size);
  });

  it("never needs more blocks than a column holds", () => {
    for (let shares = 1; shares < 5000; shares += 7) {
      expect(blocksFor(shares, blockSize(shares))).toBeLessThanOrEqual(MAX_BLOCKS);
    }
  });

  it("has an answer for an empty book", () => {
    expect(blockSize(0)).toBe(1);
  });
});

describe("blocksFor", () => {
  it("draws part of a block as a whole one, so nothing waiting is out of sight", () => {
    expect(blocksFor(1, 50)).toBe(1);
    expect(blocksFor(51, 50)).toBe(2);
    expect(blocksFor(0, 50)).toBe(0);
  });
});
