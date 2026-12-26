import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLOSED_MESSAGE, MIN_LOAN } from "@trade-rush/shared";
import { BORROW_CLOSED, INTEREST_RATE, LOAN_LIMIT, SHORT_LIMIT } from "../../config/constants.js";
import { prisma } from "../../db/client.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import * as feedRepo from "../../db/repositories/feedRepo.js";
import * as saveWrite from "../../db/repositories/saveWrite.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import type { Order } from "../../domain/engine/types.js";
import type { Entity } from "../../domain/entities/entity.js";
import { BankService } from "../../services/bankService.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { FeedRejected } from "../../domain/market/news.js";
import { EntityService } from "../../services/entityService.js";
import { REMEMBERED_REQUESTS, RequestMemory } from "../../services/requestMemory.js";
import { WriteQueue } from "../../services/writeQueue.js";
import { NETWORK_TIMEOUT_MS } from "../fixtures.js";

/** A write queue that records what is pushed and saves nothing. */
function recorder() {
  const pushed: { entry: Write; keys: string[] }[] = [];
  const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
  vi.spyOn(writes, "push").mockImplementation((entry, keys = []) => void pushed.push({ entry, keys }));
  return { writes, pushed };
}

const PRICE = 100;

function setup(options: { resting?: Order[]; bots?: string[]; inCall?: string[]; isClosed?: () => boolean } = {}) {
  const { writes, pushed } = recorder();
  const entities = new EntityService();
  const resting = options.resting ?? [];
  const bank = new BankService({
    entities,
    writes,
    priceOf: () => PRICE,
    resting: () => resting,
    isBot: (id) => (options.bots ?? []).includes(id),
    inCall: (id) => (options.inCall ?? []).includes(id),
    requests: new RequestMemory(),
    isClosed: options.isClosed,
  });
  return { bank, entities, pushed, resting };
}

const entity = (overrides: Partial<Entity> = {}): Entity => ({
  id: "team", cash: 1000, debt: 0, holdings: {}, averageCost: {}, ...overrides,
});

const restingSell = (quantity: number): Order => ({
  id: "o1", entityId: "team", stockId: "s", side: "sell", type: "limit", price: PRICE,
  quantity, filledQuantity: 0, status: "open", createdAt: 0,
});

describe("BankService margin switch and short policy", () => {
  it("is off by default, on after setMarginOn(true), and always off for a bot", () => {
    const { bank } = setup({ bots: ["bot"] });
    expect(bank.marginOn).toBe(false);
    expect(bank.shortPolicy("team").enabled).toBe(false);
    bank.setMarginOn(true);
    expect(bank.marginOn).toBe(true);
    expect(bank.shortPolicy("team").enabled).toBe(true);
    expect(bank.shortPolicy("team").priceOf("s")).toBe(PRICE);
    expect(bank.shortPolicy("bot").enabled).toBe(false);
    bank.setMarginOn(false);
    expect(bank.shortPolicy("team").enabled).toBe(false);
  });
});

describe("BankService margin switch from the organizer", () => {
  it("turns margin on and off, each a write that keeps the request id, answering what it did", () => {
    const { bank, pushed } = setup();

    expect(bank.setMargin({ requestId: "m1", on: true })).toEqual({ done: "Margin trading is on.", fresh: true });
    expect(bank.marginOn).toBe(true);
    expect(bank.setMargin({ requestId: "m2", on: false })).toEqual({ done: "Margin trading is off.", fresh: true });
    expect(bank.marginOn).toBe(false);
    expect(pushed).toEqual(["m1", "m2"].map((requestId, n) => ({
      entry: {
        feed: {
          item: { id: expect.any(String), type: "margin_switch", postedAt: expect.any(Number), details: { on: n === 0 } },
          credits: [],
          answer: { requestId },
        },
      },
      keys: [],
    })));
  });

  it("acts once for a repeated request id", () => {
    const { bank, pushed } = setup();
    bank.setMargin({ requestId: "m1", on: true });
    bank.setMargin({ requestId: "m2", on: false });

    expect(bank.setMargin({ requestId: "m1", on: true })).toEqual({ done: "Margin trading is on.", fresh: false });
    expect(bank.marginOn).toBe(false);
    expect(pushed).toHaveLength(2);
  });

  it.each([[{ requestId: "m1" }], [{ requestId: "m1", on: "on" }], [{ on: true }], [null]])("refuses %j, changing nothing", (payload) => {
    const { bank, pushed } = setup();
    expect(() => bank.setMargin(payload)).toThrow(FeedRejected);
    expect(bank.marginOn).toBe(false);
    expect(pushed).toEqual([]);
  });

  it.each([
    ["the latest row says on", { on: true }, true],
    ["the latest row says off", { on: false, requestId: "m" }, false],
    ["there is no row", null, false],
  ])("restores the switch at boot when %s", (_case, latest, on) => {
    const { bank } = setup();
    bank.setMarginOn(!on);
    bank.restoreMargin(latest);
    expect(bank.marginOn).toBe(on);
  });
});

describe("BankService risk", () => {
  it("reports the switch, the ratio, what may still be borrowed and shorted, and the call", () => {
    const { bank } = setup({ inCall: ["team"] });
    bank.setMarginOn(true);
    // assets 1,000 + 10 x 100 = 2,000; liabilities 500 + 5 x 100 = 1,000.
    const risk = bank.risk(entity({ cash: 1000, debt: 500, holdings: { s: 10, t: -5 } }), []);
    expect(risk).toEqual({
      marginOn: true,
      ratio: 2,
      loanLimit: LOAN_LIMIT,
      borrowable: LOAN_LIMIT - 500,
      shortLimit: SHORT_LIMIT,
      shortAllowance: SHORT_LIMIT - 500,
      inCall: true,
      buyRoom: {},
    });
  });

  it("reports the float-cap room in every stock held or ordered, from the net float", () => {
    const { bank, entities, resting } = setup({ resting: [{ ...restingSell(1), side: "buy", entityId: "team", stockId: "u" }] });
    entities.hydrate(entity({ holdings: { s: 30, t: -5 } }));
    entities.hydrate(entity({ id: "other", holdings: { s: 370 } }));

    // s: float 400, cap 100, holds 30. t: float -5, cap 40, short 5 covers first. u: only an open buy of 1.
    expect(bank.risk(entities.get("team"), resting).buyRoom).toEqual({ s: 70, t: 45, u: 39 });
  });

  it("has a null ratio and full allowances with nothing borrowed or short", () => {
    const { bank } = setup();
    const risk = bank.risk(entity(), []);
    expect(risk).toMatchObject({ marginOn: false, ratio: null, borrowable: LOAN_LIMIT, shortAllowance: SHORT_LIMIT, inCall: false });
  });

  it("gives 0 borrowable once debt is at or above the limit", () => {
    const { bank } = setup();
    expect(bank.risk(entity({ debt: LOAN_LIMIT }), []).borrowable).toBe(0);
    expect(bank.risk(entity({ debt: LOAN_LIMIT + 2000 }), []).borrowable).toBe(0);
  });

  it("counts resting sells in the short allowance, never below 0", () => {
    const { bank } = setup();
    // 10 held, 60 offered: 50 short x 100 = ₹5,000 committed.
    expect(bank.risk(entity({ holdings: { s: 10 } }), [restingSell(60)]).shortAllowance).toBe(SHORT_LIMIT - 5000);
    expect(bank.risk(entity({ holdings: { s: -600 } }), []).shortAllowance).toBe(0);
  });
});

describe("BankService loans", () => {
  function withTeam(overrides: Partial<Entity> = {}, options: Parameters<typeof setup>[0] = {}) {
    const made = setup(options);
    made.entities.hydrate(entity(overrides));
    made.bank.setMarginOn(true);
    return made;
  }
  const worth = (e: Entity) => e.cash - e.debt;

  it("borrowing adds to cash and debt together, net worth unchanged, in exactly one write", () => {
    const { bank, entities, pushed } = withTeam();
    const before = entities.get("team");

    expect(bank.borrow("team", { requestId: "b1", amount: 10_000 })).toEqual({ amount: 10_000, fresh: true });

    const after = entities.get("team");
    expect(after).toMatchObject({ cash: 11_000, debt: 10_000 });
    expect(worth(after)).toBe(worth(before));
    expect(pushed).toEqual([{
      entry: {
        feed: {
          item: { id: expect.any(String), type: "loan", postedAt: expect.any(Number), details: { entityId: "team", amount: 10_000 } },
          credits: [after],
          answer: { requestId: "b1" },
        },
      },
      keys: [],
    }]);
  });

  it.each([
    ["the switch is off", {}, { requestId: "r", amount: 100 }, BORROW_CLOSED, false],
    ["the amount is not whole paise", {}, { requestId: "r", amount: 1.005 }, "Enter an amount above ₹0, in whole paise.", true],
    ["the amount is not above 0", {}, { requestId: "r", amount: 0 }, "Enter an amount above ₹0, in whole paise.", true],
    ["the amount is missing", {}, { requestId: "r" }, "Enter an amount above ₹0, in whole paise.", true],
    ["the debt would pass the limit", { debt: LOAN_LIMIT - 100 }, { requestId: "r", amount: 100.01 }, "You can borrow up to ₹100.00 more.", true],
  ])("refuses a loan when %s, changing nothing", (_case, overrides, payload, message, on) => {
    const { bank, entities, pushed } = withTeam(overrides);
    bank.setMarginOn(on);
    const before = entities.get("team");

    expect(() => bank.borrow("team", payload)).toThrow(new OrderRejected(message));
    expect(entities.get("team")).toBe(before);
    expect(pushed).toEqual([]);
  });

  it("refuses a bot", () => {
    const { bank, entities, pushed } = setup({ bots: ["bot"] });
    entities.hydrate(entity({ id: "bot" }));
    bank.setMarginOn(true);

    expect(() => bank.borrow("bot", { requestId: randomUUID(), amount: 100 })).toThrow(OrderRejected);
    expect(entities.get("bot").debt).toBe(0);
    expect(pushed).toEqual([]);
  });

  it("lets a team borrow right up to the limit", () => {
    const { bank, entities } = withTeam({ debt: LOAN_LIMIT - MIN_LOAN });
    bank.borrow("team", { requestId: randomUUID(), amount: MIN_LOAN });
    expect(entities.get("team").debt).toBe(LOAN_LIMIT);
  });

  it("repays from cash, in one write, also with the switch off", () => {
    const { bank, entities, pushed } = withTeam({ cash: 5000, debt: 3000 });
    bank.setMarginOn(false);

    expect(bank.repay("team", { requestId: "p1", amount: 1000 })).toEqual({ amount: 1000, fresh: true });
    expect(entities.get("team")).toMatchObject({ cash: 4000, debt: 2000 });
    expect(pushed).toEqual([{
      entry: {
        feed: {
          item: { id: expect.any(String), type: "repay", postedAt: expect.any(Number), details: { entityId: "team", amount: 1000 } },
          credits: [entities.get("team")],
          answer: { requestId: "p1" },
        },
      },
      keys: [],
    }]);
  });

  it("caps a repayment at the debt and at free cash, where a resting buy's cash is not free", () => {
    const buy: Order = { ...restingSell(10), side: "buy", price: 100 }; // ₹1,000 reserved
    const capped = withTeam({ cash: 5000, debt: 300 });
    expect(capped.bank.repay("team", { requestId: randomUUID(), amount: 1000 })).toEqual({ amount: 300, fresh: true });
    expect(capped.entities.get("team")).toMatchObject({ cash: 4700, debt: 0 });

    const reserved = withTeam({ cash: 1500, debt: 3000 }, { resting: [buy] });
    expect(reserved.bank.repay("team", { requestId: randomUUID(), amount: 3000 })).toEqual({ amount: 500, fresh: true });
    expect(reserved.entities.get("team")).toMatchObject({ cash: 1000, debt: 2500 });
  });

  it.each([
    ["there is no debt", { debt: 0 }, "You have no loan to repay."],
    ["no cash is free", { cash: 0, debt: 100 }, "You have no free cash to repay with."],
  ])("refuses a repayment when %s, changing nothing", (_case, overrides, message) => {
    const { bank, entities, pushed } = withTeam(overrides);
    const before = entities.get("team");
    expect(() => bank.repay("team", { requestId: randomUUID(), amount: 10 })).toThrow(new OrderRejected(message));
    expect(entities.get("team")).toBe(before);
    expect(pushed).toEqual([]);
  });
});

describe("BankService loan request ids", () => {
  function twoTeams() {
    const made = setup();
    made.entities.hydrate(entity({ id: "a", cash: 1000, debt: 500 }));
    made.entities.hydrate(entity({ id: "b", cash: 1000, debt: 500 }));
    made.bank.setMarginOn(true);
    return made;
  }

  it.each(["borrow", "repay"] as const)("applies a resent %s once, answering the repeat with the first result", (kind) => {
    const { bank, entities, pushed } = twoTeams();
    const first = bank[kind]("a", { requestId: "r1", amount: 100 });
    const after = entities.get("a");

    // A resend, even with another amount, is answered with what the first did.
    expect(bank[kind]("a", { requestId: "r1", amount: 300 })).toEqual({ ...first, fresh: false });
    expect(entities.get("a")).toBe(after);
    expect(pushed).toHaveLength(1);
  });

  it("never answers one team with another team's request id", () => {
    const { bank, entities, pushed } = twoTeams();
    bank.borrow("a", { requestId: "same", amount: 100 });

    expect(bank.borrow("b", { requestId: "same", amount: 200 })).toEqual({ amount: 200, fresh: true });
    expect(entities.get("b")).toMatchObject({ cash: 1200, debt: 700 });
    expect(pushed).toHaveLength(2);
  });

  it("keeps a borrow and a repay with the same id apart", () => {
    const { bank, entities } = twoTeams();
    bank.borrow("a", { requestId: "same", amount: 100 });
    expect(bank.repay("a", { requestId: "same", amount: 50 })).toEqual({ amount: 50, fresh: true });
    expect(entities.get("a")).toMatchObject({ cash: 1050, debt: 550 });
  });

  it("does not remember a refusal, so the same id may succeed later", () => {
    const { bank, entities } = twoTeams();
    bank.setMarginOn(false);
    expect(() => bank.borrow("a", { requestId: "r1", amount: 100 })).toThrow(new OrderRejected(BORROW_CLOSED));
    bank.setMarginOn(true);
    expect(bank.borrow("a", { requestId: "r1", amount: 100 })).toEqual({ amount: 100, fresh: true });
    expect(entities.get("a").debt).toBe(600);
  });

  it.each([
    ["missing", { amount: 100 }],
    ["empty", { requestId: "", amount: 100 }],
    ["over 64 characters", { requestId: "x".repeat(65), amount: 100 }],
    ["not text", { requestId: 7, amount: 100 }],
  ])("refuses a request id that is %s, as a plain refusal, changing nothing", (_case, payload) => {
    const { bank, entities, pushed } = twoTeams();
    const before = entities.get("a");
    for (const kind of ["borrow", "repay"] as const) {
      expect(() => bank[kind]("a", payload)).toThrow(new OrderRejected("A request id of 1 to 64 characters is required."));
    }
    expect(entities.get("a")).toBe(before);
    expect(pushed).toEqual([]);
  });

  it("accepts a request id of exactly 64 characters", () => {
    const { bank } = twoTeams();
    expect(bank.borrow("a", { requestId: "x".repeat(64), amount: MIN_LOAN }).fresh).toBe(true);
  });

  it("after a restart answers a resend from the saved rows, for that team only", () => {
    const { bank, entities, pushed } = twoTeams();
    bank.loadLoans("loan", [{ requestId: "r1", answer: { entityId: "a", amount: 100 } }]);
    bank.loadLoans("repay", [{ requestId: "r2", answer: { entityId: "a", amount: 40 } }]);

    expect(bank.borrow("a", { requestId: "r1", amount: 100 })).toEqual({ amount: 100, fresh: false });
    expect(bank.repay("a", { requestId: "r2", amount: 40 })).toEqual({ amount: 40, fresh: false });
    expect(entities.get("a")).toMatchObject({ cash: 1000, debt: 500 });
    expect(pushed).toEqual([]);
    expect(bank.borrow("b", { requestId: "r1", amount: 100 }).fresh).toBe(true);
    expect(bank.repay("a", { requestId: "r1", amount: 10 }).fresh).toBe(true);
  });
});

describe("BankService interest", () => {
  function debtors() {
    const made = setup();
    made.entities.hydrate(entity({ id: "a", cash: 100, debt: 1000 }));
    made.entities.hydrate(entity({ id: "b", cash: 50, debt: 0.3 }));
    made.entities.hydrate(entity({ id: "c", cash: 70, debt: 0 }));
    return made;
  }

  it("charges each debt the rate, growing only debt, in one write", () => {
    const { bank, entities, pushed } = debtors();

    const result = bank.interest({ requestId: "r1" });

    expect(INTEREST_RATE).toBe(0.02);
    expect(result).toEqual({
      charges: [{ entityId: "a", amount: 20 }, { entityId: "b", amount: 0.01 }],
      preview: { debtors: 2, total: 20.01 },
      fresh: true,
    });
    expect(entities.all().map(({ id, cash, debt }) => [id, cash, debt])).toEqual([["a", 100, 1020], ["b", 50, 0.31], ["c", 70, 0]]);
    expect(pushed).toEqual([{
      entry: {
        feed: {
          item: { id: expect.any(String), type: "interest", postedAt: expect.any(Number), details: { total: 20.01, debtors: 2 } },
          credits: [entities.get("a"), entities.get("b")],
          answer: { requestId: "r1" },
        },
      },
      keys: [],
    }]);
  });

  it("charges once for the same requestId, answering the retry with the first answer", () => {
    const { bank, entities, pushed } = debtors();
    const first = bank.interest({ requestId: "r1" });

    const again = bank.interest({ requestId: "r1" });

    expect(again).toEqual({ ...first, fresh: false });
    expect(entities.get("a").debt).toBe(1020);
    expect(pushed).toHaveLength(1);
  });

  it("charges once for a request answered before a restart", () => {
    const { bank, entities, pushed } = debtors();
    bank.loadInterest([{ requestId: "r1", answer: { total: 20.01, debtors: 2 } }]);

    expect(bank.interest({ requestId: "r1" })).toEqual({ charges: [], preview: { debtors: 2, total: 20.01 }, fresh: false });
    expect(entities.get("a").debt).toBe(1000);
    expect(pushed).toEqual([]);
  });

  it("previews without charging or remembering anything", () => {
    const { bank, entities, pushed } = debtors();

    expect(bank.interest({ requestId: "r1", preview: true })).toMatchObject({ preview: { debtors: 2, total: 20.01 }, fresh: false });
    expect(entities.get("a").debt).toBe(1000);
    expect(pushed).toEqual([]);
    expect(bank.interest({ requestId: "r1" }).fresh).toBe(true);
  });

  it("saves the request even with no debtors, so a retry never charges later debts", () => {
    const { bank, entities, pushed } = setup();
    entities.hydrate(entity());
    expect(bank.interest({ requestId: "r1" })).toEqual({ charges: [], preview: { debtors: 0, total: 0 }, fresh: true });
    expect(pushed).toHaveLength(1);
  });

  it("refuses a request without an id, changing nothing", () => {
    const { bank, entities, pushed } = debtors();
    expect(() => bank.interest({})).toThrow(FeedRejected);
    expect(() => bank.interest({ preview: true })).toThrow(FeedRejected);
    expect(entities.get("a").debt).toBe(1000);
    expect(pushed).toEqual([]);
  });

  it("lets debt pass the limit through interest, after which nothing is borrowable", () => {
    const { bank, entities } = setup();
    entities.hydrate(entity({ debt: LOAN_LIMIT }));
    bank.setMarginOn(true);

    bank.interest({ requestId: "r1" });

    expect(entities.get("team").debt).toBe(LOAN_LIMIT * (1 + INTEREST_RATE));
    expect(bank.risk(entities.get("team"), []).borrowable).toBe(0);
    expect(() => bank.borrow("team", { requestId: randomUUID(), amount: 0.01 })).toThrow(OrderRejected);
  });
});

describe("BankService writes saved", { timeout: NETWORK_TIMEOUT_MS }, () => {
  const id = `TEST-${randomUUID()}`;
  const recorded: Write[] = [];

  afterEach(async () => {
    const ids = recorded.splice(0).flatMap((write) => ("feed" in write ? [write.feed.item.id] : []));
    await prisma.eventLog.deleteMany({ where: { id: { in: ids } } });
    await prisma.entity.deleteMany({ where: { id } });
  }, NETWORK_TIMEOUT_MS);

  it("leaves the row's cash and debt equal to memory after a loan, a repayment and interest; re-saving changes nothing", async () => {
    const entities = new EntityService();
    entities.hydrate(await entityRepo.create(id, "Test entity", 1000));
    const writes = new WriteQueue<Write>(async (write) => {
      recorded.push(write);
      await saveWrite.save(write);
    });
    const bank = new BankService({
      entities, writes, priceOf: () => PRICE, resting: () => [], isBot: () => false, requests: new RequestMemory(),
    });
    bank.setMarginOn(true);

    bank.borrow(id, { requestId: randomUUID(), amount: 10_000.5 });
    bank.repay(id, { requestId: randomUUID(), amount: 2500.25 });
    bank.interest({ requestId: `TEST-${randomUUID()}` });
    await writes.flush();

    const row = async () => {
      const { cash, debt } = await prisma.entity.findUniqueOrThrow({ where: { id } });
      return { cash: cash.toNumber(), debt: debt.toNumber() };
    };
    const memory = { cash: entities.get(id).cash, debt: entities.get(id).debt };
    expect(memory).toEqual({ cash: 8500.25, debt: 7650.26 });
    expect(await row()).toEqual(memory);
    expect(recorded).toHaveLength(3);

    for (const write of recorded) await saveWrite.save(write);
    expect(await row()).toEqual(memory);
    expect(await prisma.eventLog.count({ where: { id: { in: recorded.map((w) => ("feed" in w ? w.feed.item.id : "")) } } })).toBe(3);
  });

  it("answers a loan or repayment resent after a restart from the saved rows, applying nothing", async () => {
    const entities = new EntityService();
    entities.hydrate(await entityRepo.create(id, "Test entity", 1000));
    const writes = new WriteQueue<Write>(async (write) => {
      recorded.push(write);
      await saveWrite.save(write);
    });
    const deps = { entities, writes, priceOf: () => PRICE, resting: () => [], isBot: () => false };
    const before = new BankService({ ...deps, requests: new RequestMemory() });
    before.setMarginOn(true);
    const [borrowId, repayId] = [`TEST-${randomUUID()}`, `TEST-${randomUUID()}`];
    before.borrow(id, { requestId: borrowId, amount: 700 });
    before.repay(id, { requestId: repayId, amount: 200 });
    await writes.flush();

    // A new server: the ledger as saved, the requests from the saved rows.
    const restarted = new EntityService();
    restarted.hydrate((await entityRepo.loadAll()).find((row) => row.id === id)!);
    const after = new BankService({ ...deps, entities: restarted, requests: new RequestMemory() });
    after.setMarginOn(true);
    after.loadLoans("loan", await feedRepo.findAnswers("loan", REMEMBERED_REQUESTS));
    after.loadLoans("repay", await feedRepo.findAnswers("repay", REMEMBERED_REQUESTS));

    expect(after.borrow(id, { requestId: borrowId, amount: 700 })).toEqual({ amount: 700, fresh: false });
    expect(after.repay(id, { requestId: repayId, amount: 200 })).toEqual({ amount: 200, fresh: false });
    expect(restarted.get(id)).toMatchObject({ cash: 1500, debt: 500 });
    await writes.flush();
    expect(recorded).toHaveLength(2);
  });
});

describe("BankService after the closing bell", () => {
  it("refuses a loan and a repayment, changing and saving nothing", () => {
    let closed = false;
    const { bank, entities, pushed } = setup({ isClosed: () => closed });
    entities.hydrate(entity({ debt: 500 }));
    bank.setMarginOn(true);
    closed = true;

    expect(() => bank.borrow("team", { requestId: "b1", amount: 100 })).toThrow(new OrderRejected(CLOSED_MESSAGE));
    expect(() => bank.repay("team", { requestId: "r1", amount: 100 })).toThrow(new OrderRejected(CLOSED_MESSAGE));
    expect(entities.get("team")).toMatchObject({ cash: 1000, debt: 500 });
    expect(pushed).toEqual([]);
  });

  it("still answers a repeat of a request that succeeded before the bell", () => {
    let closed = false;
    const { bank, entities, pushed } = setup({ isClosed: () => closed });
    entities.hydrate(entity());
    bank.setMarginOn(true);
    expect(bank.borrow("team", { requestId: "b1", amount: 300 })).toEqual({ amount: 300, fresh: true });
    expect(bank.repay("team", { requestId: "r1", amount: 100 })).toEqual({ amount: 100, fresh: true });
    closed = true;

    expect(bank.borrow("team", { requestId: "b1", amount: 300 })).toEqual({ amount: 300, fresh: false });
    expect(bank.repay("team", { requestId: "r1", amount: 100 })).toEqual({ amount: 100, fresh: false });
    expect(entities.get("team")).toMatchObject({ cash: 1200, debt: 200 });
    expect(pushed).toHaveLength(2);
  });
});
