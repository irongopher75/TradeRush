import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeWrites, type OrderWrite } from "../../db/repositories/settlementRepo.js";
import type { Order } from "../../domain/engine/types.js";
import { WriteQueue } from "../../services/writeQueue.js";

/** Single writes and batches that wait until released. Entries starting "f" are not batched. */
function batched(size = 3) {
  const calls: string[][] = [];
  const settle: ((error?: Error) => void)[] = [];
  const call = (entries: string[]) => {
    calls.push(entries);
    return new Promise<void>((resolve, reject) => settle.push((error) => (error ? reject(error) : resolve())));
  };
  const queue = new WriteQueue((entry: string) => call([entry]), {
    size,
    joins: (entry) => !entry.startsWith("f"),
    write: call,
  });
  const next = async (error?: Error) => {
    settle.shift()!(error);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { queue, calls, next };
}

describe("WriteQueue batching", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("takes what has waited, in order, up to the size, and never across an unbatched write", async () => {
    const { queue, calls, next } = batched();
    for (const entry of ["a", "b", "c", "d", "e", "f", "g"]) queue.push(entry);
    for (let i = 0; i < 5; i += 1) await next();
    expect(calls).toEqual([["a"], ["b", "c", "d"], ["e"], ["f"], ["g"]]);
    expect(queue.size).toBe(0);
  });

  it("retries exactly the same batch, however many writes arrived meanwhile", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { queue, calls, next } = batched();
    for (const entry of ["a", "b", "c"]) queue.push(entry);
    await next();
    await next(new Error("database down"));
    queue.push("d");
    await vi.advanceTimersByTimeAsync(200);
    await next();
    await next();
    expect(calls).toEqual([["a"], ["b", "c"], ["b", "c"], ["d"]]);
  });

  it("announces a key only once its last write in a batch is saved", async () => {
    const { queue, next } = batched();
    const announced: [string, number][] = [];
    queue.onSaved = (key) => announced.push([key, queue.size]);
    queue.push("a", ["x"]);
    queue.push("b", ["y"]);
    queue.push("c", ["y"]);
    await next();
    expect(announced).toEqual([["x", 2]]);
    expect(queue.waitMs("y")).toBeGreaterThan(0);
    await next();
    expect(announced).toEqual([["x", 2], ["y", 0]]);
    expect(queue.waitMs("y")).toBe(0);
  });
});

const order = (id: string, over: Partial<Order> = {}): Order => ({
  id, entityId: "e1", stockId: "s1", side: "buy", type: "limit", price: 10, quantity: 5,
  filledQuantity: 0, status: "open", createdAt: 0, ...over,
});
const placed = (mine: Order, over: Partial<OrderWrite> = {}): { placed: OrderWrite } => ({
  placed: { order: mine, fills: [], counterparts: [], entities: [], ...over },
});
const entity = (cash: number, holdings: Record<string, number>) => ({
  id: "e1", name: "A", cash, debt: 0, holdings, averageCost: {},
});

describe("mergeWrites", () => {
  it("folds a later fill or cancel into an order saved by the same batch, keeping each row's last state", () => {
    const merged = mergeWrites([
      placed(order("a")),
      placed(order("b"), { counterparts: [order("a", { filledQuantity: 2, status: "partial" }), order("old", { status: "partial" })] }),
      { cancelled: order("a", { filledQuantity: 2, status: "cancelled" }) },
      { cancelled: order("old", { status: "cancelled" }) },
    ]);
    expect(merged.orders.map(({ id, filledQuantity, status }) => [id, filledQuantity, status])).toEqual([
      ["a", 2, "cancelled"],
      ["b", 0, "open"],
    ]);
    expect(merged.updates.map(({ id, status }) => [id, status])).toEqual([["old", "cancelled"]]);
  });

  it("keeps one row per entity and per position, in match order for trades", () => {
    const trade = (id: string) => ({
      trade: { id, stockId: "s1", buyOrderId: "a", sellOrderId: "b", price: 10, quantity: 1, executedAt: 0 },
      buyerEntityId: "e1",
      sellerEntityId: "e2",
    });
    const merged = mergeWrites([
      placed(order("a"), { fills: [trade("t1"), trade("t2")], entities: [entity(100, { s1: 1 })] }),
      placed(order("b", { stockId: "s2" }), { entities: [entity(90, { s1: 1, s2: 4 })] }),
      placed(order("c"), { fills: [trade("t3")], entities: [entity(80, { s1: 2, s2: 4 })] }),
    ]);
    expect(merged.trades.map(({ id, n }) => [id, n])).toEqual([["t1", 0], ["t2", 1], ["t3", 2]]);
    expect(merged.entities).toEqual([{ id: "e1", cash: 80, debt: 0 }]);
    expect(merged.positions.map(({ stockId, quantity }) => [stockId, quantity])).toEqual([["s1", 2], ["s2", 4]]);
  });
});
