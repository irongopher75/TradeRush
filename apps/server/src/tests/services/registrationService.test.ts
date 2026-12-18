import { describe, expect, it, vi } from "vitest";
import { REGISTRATION_PAUSED_MESSAGE } from "@trade-rush/shared";
import type { Write } from "../../db/repositories/saveWrite.js";
import { FeedRejected } from "../../domain/market/news.js";
import { RegistrationService } from "../../services/registrationService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { WriteQueue } from "../../services/writeQueue.js";

function setup(marketOpen = false) {
  const pushed: Write[] = [];
  const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
  vi.spyOn(writes, "push").mockImplementation((entry) => void pushed.push(entry));
  const state = { open: marketOpen };
  const service = new RegistrationService({ writes, requests: new RequestMemory(), isMarketOpen: () => state.open });
  return { service, pushed, state };
}
const savedItem = (write: Write) => ("feed" in write ? write.feed.item : undefined);

describe("RegistrationService", () => {
  it("is open before anything is saved", () => {
    const { service } = setup();
    expect(service.isPaused).toBe(false);
    expect(service.isOpen).toBe(true);
  });

  it("pauses and resumes while the market is closed, saving one registration_switch each time", () => {
    const { service, pushed } = setup();

    expect(service.setOpen({ requestId: "r1", open: false })).toMatchObject({ done: "Registration is paused." });
    expect(service.isPaused).toBe(true);
    expect(service.isOpen).toBe(false);
    expect(service.setOpen({ requestId: "r2", open: true })).toMatchObject({ done: "Registration is open again." });
    expect(service.isOpen).toBe(true);

    expect(pushed.map((write) => savedItem(write))).toMatchObject([
      { type: "registration_switch", details: { open: false } },
      { type: "registration_switch", details: { open: true } },
    ]);
  });

  it("answers a repeated request id as first answered, and saves nothing again", () => {
    const { service, pushed } = setup();
    service.setOpen({ requestId: "r1", open: false });

    expect(service.setOpen({ requestId: "r1", open: false })).toMatchObject({ done: "Registration is paused.", fresh: false });
    expect(pushed).toHaveLength(1);
  });

  it("refuses a payload that does not say open or paused, or has no request id", () => {
    const { service, pushed } = setup();

    expect(() => service.setOpen({ requestId: "r1" })).toThrow(FeedRejected);
    expect(() => service.setOpen({ requestId: "r1", open: "no" })).toThrow(FeedRejected);
    expect(() => service.setOpen({ open: false })).toThrow(FeedRejected);
    expect(pushed).toEqual([]);
  });

  it("cannot be changed once the market is open, and is then closed whatever the switch says", () => {
    const { service, pushed, state } = setup();
    service.setOpen({ requestId: "r1", open: true });
    state.open = true;

    expect(() => service.setOpen({ requestId: "r2", open: false })).toThrow(/closed for good/);
    expect(service.isOpen).toBe(false);
    expect(pushed).toHaveLength(1);

    // Paused, then opened by the market: still closed, and still reported as paused only by the switch.
    const paused = setup();
    paused.service.setOpen({ requestId: "r1", open: false });
    paused.state.open = true;
    expect(paused.service.isOpen).toBe(false);
  });

  it("restores the latest saved switch at boot, and defaults to not paused", () => {
    const { service } = setup();

    service.restore({ open: false });
    expect(service.isPaused).toBe(true);
    service.restore({ open: true });
    expect(service.isPaused).toBe(false);
    service.restore(null);
    expect(service.isPaused).toBe(false);
    expect(service.pausedMessage).toBe(REGISTRATION_PAUSED_MESSAGE);
  });
});
