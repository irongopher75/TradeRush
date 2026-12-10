import { randomUUID } from "node:crypto";
import type { InterestPreview, RiskSnapshot } from "@trade-rush/shared";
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
import { isRecord, parseRequestId } from "../domain/market/news.js";
import type { EntityService } from "./entityService.js";
import type { RequestMemory } from "./requestMemory.js";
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

  constructor(
    private deps: {
      entities: EntityService;
      writes: WriteQueue<Write>;
      priceOf: PriceOf;
      resting: () => Order[];
      isBot: (entityId: string) => boolean;
      inCall?: (entityId: string) => boolean;
      requests: RequestMemory;
    },
  ) {}

  get marginOn(): boolean {
    return this.on;
  }

  /** Memory only. */
  setMarginOn(on: boolean): void {
    this.on = on;
  }

  /** A bot never shorts. */
  shortPolicy(entityId: string): ShortPolicy {
    return { enabled: this.on && !this.deps.isBot(entityId), priceOf: this.deps.priceOf };
  }

  risk(entity: Entity, resting: Order[]): RiskSnapshot {
    const { priceOf } = this.deps;
    return {
      marginOn: this.on,
      ratio: marginRatio(entity, priceOf),
      loanLimit: LOAN_LIMIT,
      borrowable: Math.max(0, roundMoney(LOAN_LIMIT - entity.debt)),
      shortLimit: SHORT_LIMIT,
      shortAllowance: Math.max(0, roundMoney(SHORT_LIMIT - shortExposure(availableTo(entity, resting), priceOf))),
      inCall: this.deps.inCall?.(entity.id) ?? false,
    };
  }

  /** Adds `amount` to cash and to debt together. Throws OrderRejected; a bot never borrows. */
  borrow(entityId: string, payload: unknown): { amount: number } {
    if (this.deps.isBot(entityId)) throw new OrderRejected("A market bot cannot borrow.");
    const entity = this.deps.entities.get(entityId);
    const amount = parseBorrow(amountOf(payload), entity.debt, this.on);
    this.apply("loan", entity, amount);
    return { amount };
  }

  /** Pays debt from free cash (cash a resting buy has reserved is not free), capped at both. */
  repay(entityId: string, payload: unknown): { amount: number } {
    const entity = this.deps.entities.get(entityId);
    const amount = parseRepay(amountOf(payload), entity.debt, availableTo(entity, this.deps.resting()).cash);
    this.apply("repay", entity, -amount);
    return { amount };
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

  /** `change` to cash and debt alike, in memory and as one write. */
  private apply(type: "loan" | "repay", entity: Entity, change: number): void {
    const updated = { ...entity, cash: roundMoney(entity.cash + change), debt: roundMoney(entity.debt + change) };
    this.deps.entities.commit([updated]);
    this.push(type, { entityId: entity.id, amount: Math.abs(change) }, [updated]);
  }

  /** Names no keys: no stock's position changes. */
  private push(type: LedgerEventType, details: Record<string, unknown>, credits: Entity[], answer?: FeedAnswer): void {
    const item = { id: randomUUID(), type, postedAt: Date.now(), details };
    this.deps.writes.push({ feed: answer ? { item, credits, answer } : { item, credits } });
  }
}

const amountOf = (payload: unknown): unknown => (isRecord(payload) ? payload.amount : undefined);
