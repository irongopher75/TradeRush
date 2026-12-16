import { randomUUID } from "node:crypto";
import { CLOSED_MESSAGE, type InterestPreview, type RiskSnapshot } from "@trade-rush/shared";
import { INTEREST_RATE, LOAN_LIMIT, SHORT_LIMIT, type LedgerEventType } from "../config/constants.js";
import type { FeedAnswer } from "../db/repositories/feedRepo.js";
import type { Write } from "../db/repositories/saveWrite.js";
import {
  marginRatio,
  parseBorrow,
  parseRepay,
  planInterest,
  shortExposure,
  type PriceOf,
  type ShortPolicy,
} from "../domain/bank/margin.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import type { Order } from "../domain/engine/types.js";
import { availableTo, roundMoney, type Entity } from "../domain/entities/entity.js";
import { FeedRejected, isRecord, parseRequestId } from "../domain/market/news.js";
import { buyRoom } from "../domain/regulator/floatCap.js";
import type { EntityService } from "./entityService.js";
import { REMEMBERED_REQUESTS, RequestMemory } from "./requestMemory.js";
import type { RoundGates } from "./roundService.js";
import type { WriteQueue } from "./writeQueue.js";

export interface InterestOutcome {
  charges: { entityId: string; amount: number }[];
  preview: InterestPreview;
}

/**
 * The Bank: the margin trading switch (loans and short sales together), loans, repayments, interest
 * and each team's risk. Holds no ledger of its own: cash and debt live in `EntityService`, like every
 * other balance. Each change is read, applied to memory and queued as one write with nothing awaited,
 * so it runs whole between any two orders.
 */
export class BankService {
  private on = false;
  /** Loans and repayments by team and request id; apart from `requests`, so neither crowds out the other. */
  private loans = new RequestMemory(2 * REMEMBERED_REQUESTS);

  constructor(
    private deps: {
      entities: EntityService;
      writes: WriteQueue<Write>;
      priceOf: PriceOf;
      resting: () => Order[];
      isBot: (entityId: string) => boolean;
      inCall?: (entityId: string) => boolean;
      /** A group's members; loan and short limits are multiplied by it. 1 when absent. */
      members?: (entityId: string) => number;
      requests: RequestMemory;
      /** The round's locks; absent means nothing is locked. */
      gates?: RoundGates;
      /** True once the closing bell has rung: no loan or repayment after it. */
      isClosed?: () => boolean;
    },
  ) {}

  private limits(entityId: string): { loan: number; short: number } {
    const members = this.deps.members?.(entityId) ?? 1;
    return { loan: LOAN_LIMIT * members, short: SHORT_LIMIT * members };
  }

  get marginOn(): boolean {
    return this.on;
  }

  /** Memory only. */
  setMarginOn(on: boolean): void {
    this.on = on;
  }

  /**
   * The organizer's switch: `{ requestId, on }`, saved as one margin_switch write (latest wins at
   * boot). Throws FeedRejected. A repeated request id returns the first answer and changes nothing.
   */
  setMargin(payload: unknown): { done: string; fresh: boolean } {
    return this.deps.requests.once("margin", payload, (requestId) => {
      const { on } = payload as Record<string, unknown>;
      if (typeof on !== "boolean") throw new FeedRejected("Say whether margin trading is on or off.");
      this.on = on;
      this.push("margin_switch", { on }, [], { requestId });
      return { done: `Margin trading is ${on ? "on" : "off"}.` };
    });
  }

  /** At boot: the payload of the latest margin_switch row; none means off. */
  restoreMargin(latest: Record<string, unknown> | null): void {
    this.on = latest?.on === true;
  }

  /** A bot never shorts. */
  shortPolicy(entityId: string): ShortPolicy {
    return { enabled: this.on && !this.deps.isBot(entityId), priceOf: this.deps.priceOf, limit: this.limits(entityId).short };
  }

  risk(entity: Entity, resting: Order[]): RiskSnapshot {
    const { priceOf } = this.deps;
    const { loan, short } = this.limits(entity.id);
    return {
      marginOn: this.on,
      ratio: marginRatio(entity, priceOf),
      loanLimit: loan,
      borrowable: Math.max(0, roundMoney(loan - entity.debt)),
      shortLimit: short,
      shortAllowance: Math.max(0, roundMoney(short - shortExposure(availableTo(entity, resting), priceOf))),
      inCall: this.deps.inCall?.(entity.id) ?? false,
      buyRoom: this.buyRoomByStock(entity, resting),
    };
  }

  /** The float-cap room in every stock anyone holds or has an order in, so the ticket can warn. */
  private buyRoomByStock(entity: Entity, resting: Order[]): Record<string, number> {
    const all = this.deps.entities.all();
    const stockIds = new Set([...all.flatMap((other) => Object.keys(other.holdings)), ...resting.map((order) => order.stockId)]);
    return Object.fromEntries([...stockIds].map((stockId) => [stockId, buyRoom(entity, all, stockId, resting)]));
  }

  /**
   * Adds `amount` to cash and to debt together. Throws OrderRejected; a bot never borrows. A resend
   * with the same request id from the same team returns the first answer, not fresh, and applies nothing.
   */
  borrow(entityId: string, payload: unknown): { amount: number; fresh: boolean } {
    if (this.deps.isBot(entityId)) throw new OrderRejected("A market bot cannot borrow.");
    return this.once("loan", entityId, payload, (requestId) => {
      this.refuseIfClosed();
      this.deps.gates?.check("loans");
      const entity = this.deps.entities.get(entityId);
      const amount = parseBorrow(amountOf(payload), entity.debt, this.on, this.limits(entityId).loan);
      this.apply("loan", entity, amount, requestId);
      return { amount };
    });
  }

  /** Pays debt from free cash (cash a resting buy has reserved is not free), capped at both. Resends as `borrow`. */
  repay(entityId: string, payload: unknown): { amount: number; fresh: boolean } {
    return this.once("repay", entityId, payload, (requestId) => {
      this.refuseIfClosed();
      const entity = this.deps.entities.get(entityId);
      const amount = parseRepay(amountOf(payload), entity.debt, availableTo(entity, this.deps.resting()).cash);
      this.apply("repay", entity, -amount, requestId);
      return { amount };
    });
  }

  private refuseIfClosed(): void {
    if (this.deps.isClosed?.()) throw new OrderRejected(CLOSED_MESSAGE);
  }

  /** At boot: loans or repayments saved before a restart, oldest first, so a resend applies nothing. */
  loadLoans(type: "loan" | "repay", saved: { requestId: string; answer: object }[]): void {
    for (const { requestId, answer } of saved) {
      const { entityId, amount } = answer as { entityId?: unknown; amount?: unknown };
      if (typeof entityId !== "string" || typeof amount !== "number") continue;
      this.loans.remember(`${loanKind(type, entityId)}:${requestId}`, { amount });
    }
  }

  /** Remembered per team, so one team's request id never answers another's. */
  private once(
    type: "loan" | "repay",
    entityId: string,
    payload: unknown,
    act: (requestId: string) => { amount: number },
  ): { amount: number; fresh: boolean } {
    try {
      parseRequestId(payload);
    } catch (error) {
      // A team's refusal, worded as the organizer's would be.
      if (error instanceof FeedRejected) throw new OrderRejected(error.message);
      throw error;
    }
    return this.loans.once(loanKind(type, entityId), payload, act);
  }

  /**
   * Adds INTEREST_RATE of every debt to it (cash is untouched), as one write, saved even when nobody
   * owes so the request id survives a restart. With `preview: true` it only plans. Throws
   * FeedRejected without a request id. A repeated request id returns the first answer, not fresh.
   */
  interest(payload: unknown): InterestOutcome & { fresh: boolean } {
    if (isRecord(payload) && payload.preview === true) {
      parseRequestId(payload);
      return { ...this.planInterest().outcome, fresh: false };
    }
    return this.deps.requests.once("interest", payload, (requestId) => {
      const { outcome, entities } = this.planInterest();
      this.deps.entities.commit(entities);
      this.push("interest", { ...outcome.preview }, entities, { requestId });
      return outcome;
    });
  }

  /** At boot: interest requests answered before a restart, oldest first, so a retry charges nothing. */
  loadInterest(saved: { requestId: string; answer: object }[]): void {
    for (const { requestId, answer } of saved) {
      // Only the totals are saved, so a retry after a restart is answered without the charges.
      const { debtors, total } = answer as InterestPreview;
      this.deps.requests.remember(`interest:${requestId}`, { charges: [], preview: { debtors, total } });
    }
  }

  private planInterest(): { outcome: InterestOutcome; entities: Entity[] } {
    const { charges, total } = planInterest(this.deps.entities.all(), INTEREST_RATE);
    return {
      outcome: {
        charges: charges.map(({ entity, amount }) => ({ entityId: entity.id, amount })),
        preview: { debtors: charges.length, total },
      },
      entities: charges.map(({ entity }) => entity),
    };
  }

  /** `change` to cash and debt alike, in memory and as one write that keeps the request id. */
  private apply(type: "loan" | "repay", entity: Entity, change: number, requestId: string): void {
    const updated = { ...entity, cash: roundMoney(entity.cash + change), debt: roundMoney(entity.debt + change) };
    this.deps.entities.commit([updated]);
    this.push(type, { entityId: entity.id, amount: Math.abs(change) }, [updated], { requestId });
  }

  /** Names no keys: no stock's position changes. */
  private push(type: LedgerEventType, details: Record<string, unknown>, credits: Entity[], answer?: FeedAnswer): void {
    const item = { id: randomUUID(), type, postedAt: Date.now(), details };
    this.deps.writes.push({ feed: answer ? { item, credits, answer } : { item, credits } });
  }
}

const amountOf = (payload: unknown): unknown => (isRecord(payload) ? payload.amount : undefined);
/** The entity id is encoded, so it holds no ":" and the key's parts can never run together. */
const loanKind = (type: "loan" | "repay", entityId: string): string => `${type}:${encodeURIComponent(entityId)}`;
