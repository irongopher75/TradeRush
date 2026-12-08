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
});
