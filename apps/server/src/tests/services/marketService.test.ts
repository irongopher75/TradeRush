import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarketService } from "../../services/marketService.js";

describe("MarketService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("announces the opening once, then stops polling", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const read = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(true);
    const onOpen = vi.fn();
    const market = new MarketService(read);
    market.watch(onOpen, 10);

    await vi.advanceTimersByTimeAsync(100);

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(3);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(market.isOpen).toBe(true);
  });

  it("stays open without reading again once it has seen the opening", async () => {
    const read = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const onOpen = vi.fn();
    const market = new MarketService(read);
    expect(market.isOpen).toBe(false);

    await market.refresh();
    market.watch(onOpen, 10);
    await vi.advanceTimersByTimeAsync(100);

    expect(await market.refresh()).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("polls every two seconds until stopped", async () => {
    const read = vi.fn().mockResolvedValue(false);
    const stop = new MarketService(read).watch(vi.fn());

    await vi.advanceTimersByTimeAsync(4000);
    stop();
    await vi.advanceTimersByTimeAsync(4000);

    expect(read).toHaveBeenCalledTimes(2);
  });

  it("counts a read with no answer after five seconds as failed, and retries", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const read = vi
      .fn()
      .mockReturnValueOnce(new Promise<boolean>(() => undefined))
      .mockResolvedValue(true);
    const onOpen = vi.fn();
    new MarketService(read).watch(onOpen, 10);

    await vi.advanceTimersByTimeAsync(5009);
    expect(logged).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(logged).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10);

    expect(read).toHaveBeenCalledTimes(2);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("stays open when an abandoned read answers late with closed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let answerLate: (open: boolean) => void = () => undefined;
    const read = vi
      .fn()
      .mockReturnValueOnce(new Promise<boolean>((resolve) => (answerLate = resolve)))
      .mockResolvedValue(true);
    const market = new MarketService(read);
    market.watch(vi.fn(), 10);
    await vi.advanceTimersByTimeAsync(5020);
    expect(market.isOpen).toBe(true);

    answerLate(false);
    await vi.advanceTimersByTimeAsync(0);

    expect(market.isOpen).toBe(true);
  });

  it("logs an announcement that throws instead of crashing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = new Error("broadcast failed");
    const onOpen = vi.fn(() => {
      throw failure;
    });
    new MarketService(vi.fn().mockResolvedValue(true)).watch(onOpen, 10);

    await vi.advanceTimersByTimeAsync(100);

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(expect.any(String), failure);
  });
});
