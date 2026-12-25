import { expect, vi } from "vitest";
import { FLOAT_CAP, FLOAT_CAP_MIN, GROUP_MAX_MEMBERS, type Company } from "@trade-rush/shared";
import type { Write } from "../db/repositories/saveWrite.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import type { Order } from "../domain/engine/types.js";
import { availableTo, holdingOf, type Entity } from "../domain/entities/entity.js";
import { FeedRejected } from "../domain/market/news.js";
import { buyRoom } from "../domain/regulator/floatCap.js";
import { BankService } from "../services/bankService.js";
import { EntityService } from "../services/entityService.js";
import { FeedService } from "../services/feedService.js";
import { GroupService } from "../services/groupService.js";
import { MarginCallService } from "../services/marginCallService.js";
import { OrderService, type OrderRules } from "../services/orderService.js";
import { RequestMemory } from "../services/requestMemory.js";
import { WriteQueue } from "../services/writeQueue.js";

/*
 * A market of eight teams wired as index.ts wires it (breaks, the 25% cap, groups, margin calls), with
 * no database: every write is applied to an in-memory stand-in for the rows as it is pushed, so a
 * restart can be built from the rows alone. Test files using it mock orderRepo and tradeRepo
 * (`findResting` and `findRecent` resolving to []), so books start empty.
 */

export const T0 = 1_700_000_000_000;
export const OPENING: Record<string, number> = { s1: 100, s2: 40, s3: 250 };
export const STOCKS = Object.keys(OPENING);
export const BOT = "bot";
export const NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];
export const own = (name: string) => `id-${name}`;

/** Whole paise, so every sum below is exact integer arithmetic. */
export const paise = (amount: number): number => Math.round(amount * 100);

const company = (id: string, opening: Record<string, number>): Company => ({
  id, symbol: id.toUpperCase(), name: `Company ${id}`, sector: "Test", risk: "low", profile: "Test", openingPrice: opening[id]!,
});

export type Seed = { id: string; cash: number; debt?: number; holdings?: Record<string, number>; averageCost?: Record<string, number> };

/** What the database would hold: each ledger as its latest write left it, and the break, merge and split rows. */
interface Rows {
  ledgers: Map<string, Entity>;
  events: { type: string; payload: Record<string, unknown> }[];
}

/** Applies a write as saving it would: whole ledgers after the change, and the ledger event rows boot reads. */
function apply(rows: Rows, entry: Write): void {
  const keep = (e: Entity) => rows.ledgers.set(e.id, structuredClone(e));
  if ("placed" in entry) entry.placed.entities.forEach(keep);
  else if ("feed" in entry) {
    entry.feed.credits.forEach(keep);
    const { item, answer } = entry.feed;
    if (item.type === "break" && "details" in item) rows.events.push({ type: "break", payload: { ...item.details, ...answer } });
  } else if ("group" in entry) {
    [entry.group.group, ...entry.group.ledgers].forEach(keep);
    rows.events.push({ type: entry.group.type, payload: JSON.parse(JSON.stringify(entry.group.payload)) });
  }
}

/** Services over `ledgers`, wired as index.ts wires them. Writes go to `onWrite`. */
async function services(ledgers: Entity[], opening: Record<string, number>, onWrite: (entry: Write) => void) {
  const writes = new WriteQueue<Write>(async () => undefined);
  vi.spyOn(writes, "push").mockImplementation((entry) => onWrite(entry));
  const entities = new EntityService();
  for (const e of ledgers) entities.hydrate(structuredClone(e));
  const flags = { open: true };
  const ref: { bank?: BankService; groups?: GroupService } = {};
  const rules: OrderRules = {
    assertTradable: () => ref.groups!.assertTradable(),
    shortPolicy: (id) => ref.bank!.shortPolicy(id),
    risk: (entity, resting) => ref.bank!.risk(entity, resting),
    buyRoom: (entityId, stockId, resting) => buyRoom(entities.get(entityId), entities.all(), stockId, resting),
  };
  const orders = new OrderService(entities, () => flags.open, writes, rules);
  for (const stockId of STOCKS) await orders.rehydrate(stockId);
  const lastPrice = (stockId: string) => orders.recentTrades(stockId).at(-1)?.price;
  const priceOf = (stockId: string) => lastPrice(stockId) ?? opening[stockId]!;
  const calls = new MarginCallService({ orders, entities, writes, priceOf });
  orders.onExecuted(({ trades }) => {
    if (trades.length > 0) calls.schedule();
  });
  const feed = new FeedService({
    writes, entities, companies: STOCKS.map((s) => company(s, opening)), lastPrice, isTradingOpen: () => flags.open,
    resting: () => orders.resting(),
  });
  const groups = new GroupService({
    feed, writes, requests: new RequestMemory(), isTradingOpen: () => flags.open,
    entities, orders, priceOf, inCall: (id) => calls.inCall(id),
  });
  groups.loadTeams(NAMES.map((name) => ({ entityId: own(name), name, teamCode: name.toLowerCase() })));
  const bank = new BankService({
    entities, writes, priceOf, resting: () => orders.resting(), isBot: (id) => id === BOT,
    inCall: (id) => calls.inCall(id), members: (id) => groups.memberCount(id), requests: new RequestMemory(),
  });
  Object.assign(ref, { bank, groups });
  return { entities, orders, calls, feed, groups, bank, flags, priceOf };
}

/**
 * A market over `seeds` (every team of NAMES, plus anything else given). Time is fake. Every write is
 * applied to `rows` as it is pushed, so memory that changes without a write is caught, and a restart
 * can be built from the rows alone.
 */
export async function market(seeds: Seed[], opening: Record<string, number> = OPENING) {
  vi.useFakeTimers({ now: T0 });
  const ledgers = seeds.map(({ id, cash, debt = 0, holdings = {}, averageCost }): Entity => ({
    id, cash, debt, holdings,
    averageCost: averageCost ?? Object.fromEntries(Object.keys(holdings).map((s) => [s, opening[s]!])),
  }));
  const rows: Rows = { ledgers: new Map(ledgers.map((e) => [e.id, structuredClone(e)])), events: [] };
  const pushed: Write[] = [];
  const problems: string[] = [];
  const live = await services(ledgers, opening, (entry) => {
    pushed.push(entry);
    apply(rows, entry);
  });
  const { entities, orders, groups } = live;

  // No order is ever accepted during a break, whoever sent it.
  orders.onExecuted(({ order }) => {
    if (groups.onBreak) problems.push(`order ${order.id} (${order.entityId}) accepted during a break`);
  });

  const shares = Object.fromEntries(STOCKS.map((s) => [s, entities.all().reduce((sum, e) => sum + holdingOf(e, s), 0)]));
  const cap = (stockId: string) => Math.max(Math.floor(FLOAT_CAP * shares[stockId]!), FLOAT_CAP_MIN);
  /** What a ledger holds of a stock plus what its open buys there would add: what the cap limits. */
  const exposure = (entityId: string, stockId: string) =>
    holdingOf(entities.get(entityId), stockId) + orders.resting()
      .filter((o) => o.entityId === entityId && o.stockId === stockId && o.side === "buy")
      .reduce((sum, o) => sum + o.quantity - o.filledQuantity, 0);
  const exposures = () => new Map(entities.all().flatMap((e) => STOCKS.map((s) => [`${e.id}:${s}`, exposure(e.id, s)] as const)));

  /** The invariants after any step. `before`: exposures before a step that was not a merge or split. */
  function verify(expectedNet: number, where: string, before?: Map<string, number>): void {
    expect(problems, where).toEqual([]);
    for (const e of entities.all()) expect(e, `${where}: ${e.id} changed without a write`).toEqual(rows.ledgers.get(e.id));
    expect(netPaise(entities), `${where}: sum(cash) - sum(debt)`).toBe(expectedNet);
    for (const s of STOCKS) {
      expect(entities.all().reduce((sum, e) => sum + holdingOf(e, s), 0), `${where}: shares of ${s}`).toBe(shares[s]);
    }
    const resting = orders.resting();
    for (const e of entities.all()) {
      expect(e.cash, `${where}: ${e.id} cash`).toBeGreaterThanOrEqual(0);
      expect(e.debt, `${where}: ${e.id} debt`).toBeGreaterThanOrEqual(0);
      expect(paise(e.cash) / 100, `${where}: ${e.id} cash in paise`).toBe(e.cash);
      expect(paise(e.debt) / 100, `${where}: ${e.id} debt in paise`).toBe(e.debt);
      for (const q of Object.values(e.holdings)) expect(Number.isInteger(q), `${where}: ${e.id} whole shares`).toBe(true);
      expect(availableTo(e, resting).cash, `${where}: ${e.id} free cash`).toBeGreaterThanOrEqual(0);
      for (const s of STOCKS) {
        // A buy never takes a ledger over the cap: only a merge may land above it.
        const was = before?.get(`${e.id}:${s}`) ?? 0;
        const now = exposure(e.id, s);
        if (before && now > was) expect(now, `${where}: ${e.id} bought ${s} over the cap`).toBeLessThanOrEqual(cap(s));
      }
    }
    if (entities.all().some((e) => e.id === BOT)) {
      const bot = entities.get(BOT);
      expect(bot.debt, `${where}: bot debt`).toBe(0);
      for (const s of STOCKS) expect(holdingOf(bot, s), `${where}: bot holding ${s}`).toBeGreaterThanOrEqual(0);
    }
    // Membership: a team trades on its own ledger or its group's; a member's own ledger is empty and has no orders.
    const ledgersInUse = new Set(NAMES.map((name) => groups.ledgerOf(own(name))));
    for (const ledger of ledgersInUse) {
      const members = NAMES.filter((name) => groups.ledgerOf(own(name)) === ledger);
      expect(groups.memberCount(ledger), `${where}: members of ${ledger}`).toBe(members.length);
      expect(members.length, `${where}: group size`).toBeLessThanOrEqual(GROUP_MAX_MEMBERS);
      expect(members.filter((name) => groups.state(own(name)).isCaptain), `${where}: one captain of ${ledger}`).toHaveLength(1);
    }
    for (const e of entities.all()) {
      if (ledgersInUse.has(e.id) || e.id === BOT) continue;
      // A merged member's own ledger, or a group's that has split or merged again.
      expect(e.cash + e.debt, `${where}: ${e.id} is idle but holds money`).toBe(0);
      for (const s of STOCKS) expect(holdingOf(e, s), `${where}: ${e.id} is idle but holds ${s}`).toBe(0);
      expect(orders.openOrders(e.id), `${where}: ${e.id} is idle but has orders`).toEqual([]);
    }
  }

  /** A new server: the ledgers from the rows, the break from its latest row, membership from replaying the rest. */
  async function restart() {
    const saved: Write[] = [];
    const restored = await services([...rows.ledgers.values()], opening, (entry) => saved.push(entry));
    restored.groups.restoreBreak(rows.events.filter((e) => e.type === "break").at(-1)?.payload ?? null);
    restored.groups.replay(rows.events.filter((e) => e.type === "merge" || e.type === "split"));
    return { ...restored, saved };
  }

  /** The restarted server agrees with this one on every ledger, every team's group, and the break. */
  async function expectSameAfterRestart(where: string) {
    const restored = await restart();
    expect(restored.groups.onBreak, `${where}: break`).toBe(groups.onBreak);
    for (const e of entities.all()) {
      expect(restored.entities.get(e.id), `${where}: ${e.id}`).toEqual(e);
      // A group that merged again or split counts as one ledger again, as loan and short limits read it.
      expect(restored.groups.memberCount(e.id), `${where}: members of ${e.id}`).toBe(groups.memberCount(e.id));
    }
    for (const name of NAMES) {
      const id = own(name);
      expect(restored.groups.ledgerOf(id), `${where}: ${name}'s ledger`).toBe(groups.ledgerOf(id));
      const { captain, isCaptain, members, onBreak } = groups.state(id);
      expect(restored.groups.state(id), `${where}: ${name}'s group`).toMatchObject({ captain, isCaptain, members, onBreak });
    }
    return restored;
  }

  let n = 0;
  const order = (entityId: string, side: Order["side"], quantity: number, price?: number, stockId = "s1"): Order => ({
    id: `o${(n += 1)}`, entityId, stockId, side, type: price === undefined ? "market" : "limit", price, quantity,
    filledQuantity: 0, status: "open", createdAt: Date.now(),
  });

  /** The own id of the captain of the group `name` is in (or of `name` itself). */
  const captainOf = (name: string) => own(groups.state(own(name)).captain);

  /** `from`'s captain invites `to`; `to`'s captain accepts. */
  async function merge(from: string, to: string) {
    await groups.invite(captainOf(from), to);
    const invite = groups.state(own(to)).invites.at(-1)!;
    return groups.respond(captainOf(to), invite.id, true);
  }

  return { ...live, rows, pushed, problems, verify, exposures, restart, expectSameAfterRestart, order, captainOf, merge, cap };
}

export type Market = Awaited<ReturnType<typeof market>>;

export const netPaise = (entities: EntityService): number => entities.all().reduce((sum, e) => sum + paise(e.cash) - paise(e.debt), 0);

export function expectRefusal(error: unknown): void {
  // Anything else (a plain Error from settlement, a TypeError) means a check was missed upstream.
  if (!(error instanceof OrderRejected || error instanceof FeedRejected)) throw error;
}

let request = 0;
export const rid = (kind: string) => `${kind}-${(request += 1)}`;
export const startBreak = (m: Market) => m.groups.setBreak({ requestId: rid("break"), on: true });
export const endBreak = (m: Market) => m.groups.setBreak({ requestId: rid("break"), on: false });

/** Every team of NAMES with 10,000 and nothing else unless `overrides` says, then `more` (a bot, a market maker). */
export const teams = (overrides: Record<string, Omit<Seed, "id">> = {}, more: Seed[] = []): Seed[] => [
  ...NAMES.map((name) => ({ id: own(name), cash: 10_000, ...overrides[name] })),
  ...more,
];
