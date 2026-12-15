import { afterEach, describe, expect, it, vi } from "vitest";
import { retry } from "../../db/retry.js";

afterEach(() => vi.restoreAllMocks());

describe("retry", () => {
  it("returns the first success without waiting", async () => {
    const attempt = vi.fn(async () => 7);
    expect(await retry(attempt, { delayMs: 1 })).toBe(7);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("tries again after a failure and returns once it works", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const attempt = vi.fn().mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down")).mockResolvedValue("up");
    expect(await retry(attempt, { delayMs: 1 })).toBe("up");
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it("throws the last error after the last try, and logs only the error's name, never its text", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const attempt = vi.fn(async () => {
      throw new Error("postgres://user:secret@host");
    });
    await expect(retry(attempt, { tries: 3, delayMs: 1 })).rejects.toThrow("secret");
    expect(attempt).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
  });
});
