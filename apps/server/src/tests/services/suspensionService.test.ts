import { describe, expect, it, vi } from "vitest";
import { SUSPEND_WORD, SUSPENDED_MESSAGE } from "@trade-rush/shared";
import type { Write } from "../../db/repositories/saveWrite.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { FeedRejected } from "../../domain/market/news.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { SuspensionService } from "../../services/suspensionService.js";
import type { WriteQueue } from "../../services/writeQueue.js";

const TEAMS = [
  { id: "alpha-id", name: "Alpha" },
  { id: "bravo-id", name: "Bravo" },
];

function setup(grouped: string[] = []) {
  const pushed: Write[] = [];
  const writes = { push: (entry: Write) => void pushed.push(entry) } as unknown as WriteQueue<Write>;
  const open = new Map([["alpha-id", [{ id: "o1", stockId: "s1" }, { id: "o2", stockId: "s2" }]]]);
  const cancel = vi.fn();
  const service = new SuspensionService({
    writes,
    requests: new RequestMemory(),
    orders: { openOrders: (id: string) => (open.get(id) ?? []) as never, cancel },
    teams: () => TEAMS,
    ledgerOf: (id) => (grouped.includes(id) ? "group-ledger" : id),
    now: () => 1000,
  });
  return { service, pushed, cancel };
}
const suspendPayload = (teamName: string, extra: object = {}) => ({ requestId: crypto.randomUUID(), teamName, word: SUSPEND_WORD, ...extra });
const reinstatePayload = (teamName: string) => ({ requestId: crypto.randomUUID(), teamName });

describe("SuspensionService", () => {
  it("suspends a team by name in any case, cancels its open orders, and saves one suspend row", () => {
    const { service, pushed, cancel } = setup();
    const result = service.suspend(suspendPayload("  alpha "));

    expect(result).toMatchObject({ done: "Alpha is suspended.", entityId: "alpha-id", fresh: true });
    expect(service.isSuspended("alpha-id")).toBe(true);
    expect(service.isSuspended("bravo-id")).toBe(false);
    expect(cancel.mock.calls).toEqual([["s1", "o1", "alpha-id"], ["s2", "o2", "alpha-id"]]);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ feed: { item: { type: "suspend", details: { entityId: "alpha-id" } }, credits: [] } });
  });

  it("answers a repeated request id once, without a second write or cancel", () => {
    const { service, pushed, cancel } = setup();
    const payload = suspendPayload("Alpha");
    service.suspend(payload);
    const again = service.suspend(payload);

    expect(again).toMatchObject({ done: "Alpha is suspended.", fresh: false });
    expect(pushed).toHaveLength(1);
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("refuses without the typed word, an unknown team, a team already suspended, and a team in a group", () => {
    const { service } = setup(["bravo-id"]);
    expect(() => service.suspend(suspendPayload("Alpha", { word: "suspend" }))).toThrow(FeedRejected);
    expect(() => service.suspend(suspendPayload("Nobody"))).toThrow("There is no team called “Nobody”.");
    expect(() => service.suspend(suspendPayload("Bravo"))).toThrow("Split the group first");
    service.suspend(suspendPayload("Alpha"));
    expect(() => service.suspend(suspendPayload("Alpha"))).toThrow("already suspended");
  });

  it("refuses a bot: it is not a participant team", () => {
    const { service } = setup();
    expect(() => service.suspend(suspendPayload("Market bot (Momentum)"))).toThrow("There is no team called");
  });

  it("reinstates, and refuses a team that is not suspended", () => {
    const { service, pushed } = setup();
    expect(() => service.reinstate(reinstatePayload("Alpha"))).toThrow("not suspended");
    service.suspend(suspendPayload("Alpha"));
    const result = service.reinstate(reinstatePayload("alpha"));

    expect(result).toMatchObject({ done: "Alpha is reinstated.", fresh: true });
    expect(service.isSuspended("alpha-id")).toBe(false);
    expect(pushed.map((write) => ("feed" in write ? write.feed.item.type : null))).toEqual(["suspend", "reinstate"]);
  });

  it("assertActive throws the suspended message only for a suspended team", () => {
    const { service } = setup();
    service.suspend(suspendPayload("Alpha"));
    expect(() => service.assertActive("alpha-id")).toThrow(new OrderRejected(SUSPENDED_MESSAGE));
    expect(() => service.assertActive("bravo-id")).not.toThrow();
  });

  it("replays saved rows oldest first, so the latest word on a team wins, and ignores rows without a team", () => {
    const { service } = setup();
    service.replay([
      { type: "suspend", payload: { entityId: "alpha-id" } },
      { type: "suspend", payload: { entityId: "bravo-id" } },
      { type: "reinstate", payload: { entityId: "alpha-id" } },
      { type: "suspend", payload: {} },
      { type: "suspend", payload: null },
    ]);
    expect(service.isSuspended("alpha-id")).toBe(false);
    expect(service.isSuspended("bravo-id")).toBe(true);
  });
});
