import { randomUUID } from "node:crypto";
import { FEED_RECENT_LIMIT, money, type Company, type DividendPreview, type FeedItem } from "@trade-rush/shared";
import type { FeedAnswer } from "../db/repositories/feedRepo.js";
import type { Write } from "../db/repositories/saveWrite.js";
import type { Entity } from "../domain/entities/entity.js";
import { parsePerShare, planDividend } from "../domain/market/dividends.js";
import { FeedRejected, isRecord, parsePost, parseRequestId } from "../domain/market/news.js";
import type { EntityService } from "./entityService.js";

export interface DividendOutcome {
  item: FeedItem;
  credits: { entityId: string; amount: number }[];
  preview: DividendPreview;
}
import type { WriteQueue } from "./writeQueue.js";

/** Organizer requests remembered, so a retry of one of these is answered rather than acted on again. */
export const REMEMBERED_REQUESTS = 200;

/**
 * The feed of news, rumours and dividends. Keeps the latest items in memory, assigns ids and times,
 * and hands each item to the write queue, answering without waiting for the save. Nothing here
 * awaits, so each request runs whole between two orders. An item touches no book, trade or price.
 */
export class FeedService {
  private items: FeedItem[] = [];
  /** By request kind and id, in arrival order: what the first request with that id answered. */
  private answered = new Map<string, object>();
  private companies: ReadonlyMap<string, Company>;
  private stockIds: ReadonlySet<string>;

  constructor(
    private deps: {
      writes: WriteQueue<Write>;
      entities: EntityService;
      companies: Company[];
      lastPrice: (stockId: string) => number | undefined;
      isTradingOpen: () => boolean;
    },
  ) {
    this.companies = new Map(deps.companies.map((company) => [company.id, company]));
    this.stockIds = new Set(this.companies.keys());
  }

  /**
   * At boot: the saved items, oldest first, with their answers. A request answered before the
   * restart is answered the same way again, not acted on.
   */
  load(saved: { item: FeedItem; answer?: FeedAnswer }[]): void {
    this.items = saved.map(({ item }) => item).slice(-FEED_RECENT_LIMIT);
    for (const { item, answer } of saved) {
      if (!answer) continue;
      const { requestId, ...rest } = answer;
      this.remember(`${item.type}:${requestId}`, { item, ...rest });
    }
  }

  /** Up to FEED_RECENT_LIMIT items, oldest first. */
  recent(): FeedItem[] {
    return [...this.items];
  }

  /** Throws FeedRejected for a bad post. A repeated request id returns the first item, not fresh. */
  post(type: "news" | "rumour", payload: unknown): { item: FeedItem; fresh: boolean } {
    return this.once(type, payload, (requestId) => {
      const { stockId, headline, body } = parsePost(payload, this.stockIds);
      const item: FeedItem = { id: randomUUID(), type, stockId, headline, body, postedAt: Date.now() };
      this.publish(item, [], { requestId });
      return { item };
    });
  }

  /**
   * Pays every holder of a company `shares x perShare`, applied to memory in one step with nothing
   * awaited, then queued with its feed item as one write naming no keys (only cash changes, so no
   * company is held as saving). With `preview: true` it only plans: nothing is applied, saved or
   * remembered, and the item is a draft. Throws FeedRejected while trading has not opened, for an
   * unknown company or a refused amount. A repeated request id returns the first outcome.
   */
  dividend(payload: unknown): DividendOutcome & { fresh: boolean } {
    if (isRecord(payload) && payload.preview === true) {
      parseRequestId(payload);
      return { ...this.planDividend(payload).outcome, fresh: false };
    }
    return this.once("dividend", payload, (requestId) => {
      const { outcome, entities } = this.planDividend(payload as Record<string, unknown>);
      this.deps.entities.commit(entities);
      this.publish(outcome.item, entities, { requestId, credits: outcome.credits, preview: outcome.preview });
      return outcome;
    });
  }

  private planDividend(payload: Record<string, unknown>): { outcome: DividendOutcome; entities: Entity[] } {
    if (!this.deps.isTradingOpen()) throw new FeedRejected("Dividends are paid once trading has opened.");
    const company = typeof payload.stockId === "string" ? this.companies.get(payload.stockId) : undefined;
    if (!company) throw new FeedRejected("No such company.");
    const perShare = parsePerShare(payload.perShare, this.deps.lastPrice(company.id) ?? company.openingPrice);
    const { credits, shares, total } = planDividend(this.deps.entities.all(), company.id, perShare);
    const item: FeedItem = {
      id: randomUUID(),
      type: "dividend",
      stockId: company.id,
      headline: `${company.name} pays a dividend of ₹${money(perShare)} per share`,
      perShare,
      postedAt: Date.now(),
    };
    return {
      outcome: {
        item,
        credits: credits.map(({ entity, amount }) => ({ entityId: entity.id, amount })),
        preview: { holders: credits.length, shares, total, shorts: 0, charged: 0 },
      },
      entities: credits.map(({ entity }) => entity),
    };
  }

  /**
   * Runs `act` unless a request of this kind with the same id has already succeeded, in which case
   * its first answer is returned. Looked up before anything is checked, so a retry gets the first
   * answer even if the same request would now be refused. A refusal is not remembered.
   */
  private once<T extends object>(kind: string, payload: unknown, act: (requestId: string) => T): T & { fresh: boolean } {
    const requestId = parseRequestId(payload);
    const key = `${kind}:${requestId}`;
    const first = this.answered.get(key) as T | undefined;
    if (first) return { ...first, fresh: false };
    const answer = act(requestId);
    this.remember(key, answer);
    return { ...answer, fresh: true };
  }

  private remember(key: string, answer: object): void {
    this.answered.set(key, answer);
    if (this.answered.size > REMEMBERED_REQUESTS) this.answered.delete(this.answered.keys().next().value!);
  }

  /** Keeps the item and queues it, with any credited entities and its answer, as one write naming no keys. */
  private publish(item: FeedItem, credits: Entity[], answer: FeedAnswer): void {
    this.items = [...this.items, item].slice(-FEED_RECENT_LIMIT);
    this.deps.writes.push({ feed: { item, credits, answer } });
  }
}
