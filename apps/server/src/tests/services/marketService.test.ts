import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FeedRejected } from "../../domain/market/news.js";
import { MarketService } from "../../services/marketService.js";

/** The saved open flag, in memory: tests never write MarketState. */
function savedFlag(open = false) {
  const flag = { open };
  return {
    flag,
    read: vi.fn(async () => flag.open),
    write: vi.fn(async () => {
      flag.open = true;
    }),
  };
}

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
    const market = new MarketService(read, vi.fn());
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
    const market = new MarketService(read, vi.fn());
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
    const stop = new MarketService(read, vi.fn()).watch(vi.fn());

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
    new MarketService(read, vi.fn()).watch(onOpen, 10);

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
    const market = new MarketService(read, vi.fn());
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
    new MarketService(vi.fn().mockResolvedValue(true), vi.fn()).watch(onOpen, 10);

    await vi.advanceTimersByTimeAsync(100);

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(expect.any(String), failure);
  });

  describe("opened by the organizer", () => {
    it("saves the flag, opens at once and announces once, also when a poll sees it later", async () => {
      const { flag, read, write } = savedFlag();
      const onOpen = vi.fn();
      const market = new MarketService(read, write);
      market.watch(onOpen, 10);

      expect(await market.open()).toEqual({ fresh: true });
      expect(flag.open).toBe(true);
      expect(market.isOpen).toBe(true);
      expect(onOpen).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(100);
      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it("answers a second open as not fresh, saving and announcing nothing more", async () => {
      const { read, write } = savedFlag();
      const onOpen = vi.fn();
      const market = new MarketService(read, write);
      market.watch(onOpen, 10);

      await market.open();
      expect(await market.open()).toEqual({ fresh: false });
      expect(write).toHaveBeenCalledTimes(1);
      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it("does not announce again after the terminal command opened it", async () => {
      const { flag, read, write } = savedFlag();
      const onOpen = vi.fn();
      const market = new MarketService(read, write);
      market.watch(onOpen, 10);
      flag.open = true;
      await vi.advanceTimersByTimeAsync(20);
      expect(onOpen).toHaveBeenCalledTimes(1);

      expect(await market.open()).toEqual({ fresh: false });
      expect(write).not.toHaveBeenCalled();
      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it("does not announce a market that was open before the server started", async () => {
      const { read, write } = savedFlag(true);
      const onOpen = vi.fn();
      const market = new MarketService(read, write);
      await market.refresh();
      market.watch(onOpen, 10);

      expect(await market.open()).toEqual({ fresh: false });
      expect(onOpen).not.toHaveBeenCalled();
    });

    it("opens once for two opens at the same moment", async () => {
      const { read, write } = savedFlag();
      const onOpen = vi.fn();
      const market = new MarketService(read, write);
      market.watch(onOpen, 10);

      const answers = await Promise.all([market.open(), market.open()]);

      expect(answers.map(({ fresh }) => fresh).sort()).toEqual([false, true]);
      expect(write).toHaveBeenCalledTimes(1);
      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it("stays closed and announces nothing when the flag could not be saved", async () => {
      const { read, write } = savedFlag();
      write.mockRejectedValueOnce(new Error("down"));
      const onOpen = vi.fn();
      const market = new MarketService(read, write);
      market.watch(onOpen, 10);

      await expect(market.open()).rejects.toThrow("down");
      expect(market.isOpen).toBe(false);
      expect(onOpen).not.toHaveBeenCalled();

      expect(await market.open()).toEqual({ fresh: true });
      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it("answers a retried request as it was first answered, and another request as already open", async () => {
      const { read, write } = savedFlag();
      const market = new MarketService(read, write);
      market.watch(vi.fn(), 10);

      expect(await market.openRequest({ requestId: "r1" })).toEqual({ done: "Market open. Registration closed." });
      expect(await market.openRequest({ requestId: "r1" })).toEqual({ done: "Market open. Registration closed." });
      expect(await market.openRequest({ requestId: "r2" })).toEqual({ done: "The market is already open." });
    });

    it("refuses a request with no id before saving anything", async () => {
      const { read, write } = savedFlag();
      const market = new MarketService(read, write);

      await expect(market.openRequest({})).rejects.toBeInstanceOf(FeedRejected);
      expect(write).not.toHaveBeenCalled();
      expect(market.isOpen).toBe(false);
    });
  });
});
