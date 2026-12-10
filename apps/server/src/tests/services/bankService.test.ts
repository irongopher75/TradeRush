import { describe, expect, it, vi } from "vitest";
import { LOAN_LIMIT, SHORT_LIMIT } from "../../config/constants.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import type { Order } from "../../domain/engine/types.js";
import type { Entity } from "../../domain/entities/entity.js";
import { BankService } from "../../services/bankService.js";
import { EntityService } from "../../services/entityService.js";
import { WriteQueue } from "../../services/writeQueue.js";

/** A write queue that records what is pushed and saves nothing. */
function recorder() {
  const pushed: { entry: Write; keys: string[] }[] = [];
  const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
  vi.spyOn(writes, "push").mockImplementation((entry, keys = []) => void pushed.push({ entry, keys }));
  return { writes, pushed };
}

const PRICE = 100;

function setup(options: { resting?: Order[]; bots?: string[]; inCall?: string[] } = {}) {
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
    });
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
