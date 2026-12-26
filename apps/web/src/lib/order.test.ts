import { lockedMessage, shortLockedSellMessage } from "@trade-rush/shared";
import { describe, expect, it } from "vitest";
import {
  SHORT_LIMIT,
  shortLimitMessage,
  type PortfolioSnapshot,
  type RiskSnapshot,
  type SubmitOrderPayload,
} from "@trade-rush/shared";
import { BREAK_MESSAGE, CLOSED_MESSAGE, PAUSED_MESSAGE, ROUND_WAITING_MESSAGE, floatCapMessage } from "@trade-rush/shared";
import { floatCap, shortSale, shortfall, tradingBlock } from "./order";
import { defaultGroup } from "../store/marketStore";

const risk = (patch: Partial<RiskSnapshot> = {}): RiskSnapshot => ({
  marginOn: true,
  ratio: null,
  loanLimit: 100000,
  borrowable: 100000,
  shortLimit: SHORT_LIMIT,
  shortAllowance: 5000,
  buyRoom: {},
  inCall: false,
  ...patch,
});

const portfolio = (free: number, patch: Partial<RiskSnapshot> = {}): PortfolioSnapshot => ({
  id: "me",
  cash: 1000,
  debt: 0,
  holdings: { a: free },
  averageCost: { a: 100 },
  availableCash: 1000,
  availableHoldings: { a: free },
  saving: {},
  risk: risk(patch),
});

const sell = (quantity: number): SubmitOrderPayload => ({
  stockId: "a",
  side: "sell",
  type: "market",
  quantity,
});

describe("shortSale", () => {
  it("is nothing for a sell within the free holding, or a buy", () => {
    expect(shortSale(sell(10), portfolio(10), 100)).toBeUndefined();
    expect(shortSale({ ...sell(50), side: "buy" }, portfolio(0), 100)).toBeUndefined();
  });

  it("counts only the shares past the free holding as short", () => {
    expect(shortSale(sell(30), portfolio(10), 100)).toEqual({ shortQuantity: 20, allowanceLeft: 3000 });
  });

  it("counts every share as short when the free holding is already short", () => {
    expect(shortSale(sell(10), portfolio(-5), 100)).toEqual({ shortQuantity: 10, allowanceLeft: 4000 });
  });

  it("goes below nothing when the sale is over the allowance", () => {
    expect(shortSale(sell(51), portfolio(0), 100)?.allowanceLeft).toBe(-100);
  });
});

describe("shortfall for a sell over the free holding", () => {
  it("while short selling is locked, gives the server's refusal with the free count, once", () => {
    const locked = lockedMessage("shorting", 3);
    for (const free of [10, 0]) {
      expect(shortfall(sell(30), 0, portfolio(free), 100, locked)).toEqual({ message: shortLockedSellMessage(free) });
    }
  });

  it("keeps the old refusals while margin trading is off", () => {
    expect(shortfall(sell(30), 0, portfolio(10, { marginOn: false }), 100)).toEqual({
      message: "You can sell up to 10 shares.",
    });
    expect(shortfall(sell(30), 0, portfolio(0, { marginOn: false }), 100)).toEqual({
      message: "You have no shares of this company free to sell.",
    });
  });

  it("passes a short sale within the allowance", () => {
    expect(shortfall(sell(30), 0, portfolio(0), 100)).toBeUndefined();
  });

  it("passes a short sale landing exactly on the allowance", () => {
    expect(shortfall(sell(50), 0, portfolio(0), 100)).toBeUndefined();
  });

  it("refuses a short sale one paisa over, in the server's words", () => {
    expect(shortfall(sell(50), 0, portfolio(0, { shortAllowance: 4999.99 }), 100)).toEqual({
      message: shortLimitMessage(4999.99),
    });
    expect(shortfall(sell(1), 0, portfolio(0, { shortAllowance: 0 }), 100)).toEqual({
      message: shortLimitMessage(0),
    });
  });

  it("waits for the price before judging a short sale", () => {
    expect(shortfall(sell(1), 0, portfolio(0), null)).toEqual({ message: "Loading the price." });
  });

  it("never stops a sell within the free holding", () => {
    expect(shortfall(sell(10), 0, portfolio(10, { shortAllowance: 0 }), null)).toBeUndefined();
  });
});

describe("floatCap", () => {
  const buy = (quantity: number, stockId = "a"): SubmitOrderPayload => ({ stockId, side: "buy", type: "market", quantity });

  it("refuses a buy above the room left, in the server's words", () => {
    expect(floatCap(buy(30), risk({ buyRoom: { a: 20 } }))).toBe(floatCapMessage(30, 20));
  });

  it("allows a buy within the room, and exactly the room", () => {
    expect(floatCap(buy(20), risk({ buyRoom: { a: 20 } }))).toBeUndefined();
  });

  it("treats a stock with no entry as unlimited, and never limits a sell", () => {
    expect(floatCap(buy(9999, "b"), risk({ buyRoom: { a: 20 } }))).toBeUndefined();
    expect(floatCap({ ...buy(30), side: "sell" }, risk({ buyRoom: { a: 0 } }))).toBeUndefined();
  });

  it("refuses any buy when the room is 0", () => {
    expect(floatCap(buy(1), risk({ buyRoom: { a: 0 } }))).toBe(floatCapMessage(1, 0));
  });
});

describe("tradingBlock", () => {
  const group = defaultGroup("Alpha");

  it("lets a team on its own and every member of a group trade", () => {
    expect(tradingBlock(group)).toBeUndefined();
    expect(tradingBlock({ ...group, isCaptain: false, captain: "Beta" })).toBeUndefined();
  });

  it("blocks everyone during a break", () => {
    expect(tradingBlock({ ...group, onBreak: true })).toBe(BREAK_MESSAGE);
    expect(tradingBlock({ ...group, onBreak: true, isCaptain: false, captain: "Beta" })).toBe(BREAK_MESSAGE);
  });

  it("blocks everyone, break or not, unless the round is running, in the server's words", () => {
    expect(tradingBlock(group, "running")).toBeUndefined();
    expect(tradingBlock({ ...group, onBreak: true }, "running")).toBe(BREAK_MESSAGE);
    for (const onBreak of [false, true]) {
      expect(tradingBlock({ ...group, onBreak }, "waiting")).toBe(ROUND_WAITING_MESSAGE);
      expect(tradingBlock({ ...group, onBreak }, "paused")).toBe(PAUSED_MESSAGE);
      expect(tradingBlock({ ...group, onBreak }, "ended")).toBe(CLOSED_MESSAGE);
    }
  });
});
