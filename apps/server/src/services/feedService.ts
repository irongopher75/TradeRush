import { randomUUID } from "node:crypto";
import { FEED_RECENT_LIMIT, money, type Company, type DividendPreview, type FeatureKey, type FeedItem } from "@trade-rush/shared";
import type { FeedAnswer } from "../db/repositories/feedRepo.js";
import type { Write } from "../db/repositories/saveWrite.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import type { Order } from "../domain/engine/types.js";
import { availableTo, type Entity } from "../domain/entities/entity.js";
import { parsePerShare, planDividend } from "../domain/market/dividends.js";
import { FeedRejected, isRecord, parsePost, parseRequestId } from "../domain/market/news.js";
import type { EntityService } from "./entityService.js";
import { RequestMemory } from "./requestMemory.js";
import type { RoundGates } from "./roundService.js";

export interface DividendOutcome {
  item: FeedItem;
  credits: { entityId: string; amount: number }[];
  preview: DividendPreview;
}
import type { WriteQueue } from "./writeQueue.js";

export { REMEMBERED_REQUESTS } from "./requestMemory.js";

/**
 * The feed of news, rumours and dividends. Keeps the latest items in memory, assigns ids and times,
 * and hands each item to the write queue, answering without waiting for the save. Nothing here
 * awaits, so each request runs whole between two orders. An item touches no book, trade or price.
 */
export class FeedService {
  private items: FeedItem[] = [];
  private requests = new RequestMemory();
  private companies: ReadonlyMap<string, Company>;
  private stockIds: ReadonlySet<string>;

  constructor(
    private deps: {
      writes: WriteQueue<Write>;
      entities: EntityService;
      companies: Company[];
      lastPrice: (stockId: string) => number | undefined;
      isTradingOpen: () => boolean;
      /** Every resting order, so a short's dividend charge leaves resting buys their cash. */
      resting: () => Order[];
      /** The round's locks; absent means nothing is locked. */
      gates?: RoundGates;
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
      this.requests.remember(`${item.type}:${requestId}`, { item, ...rest });
    }
  }

  /** Up to FEED_RECENT_LIMIT items, oldest first. */
  recent(): FeedItem[] {
    return [...this.items];
  }

  /**
   * Throws FeedRejected for a bad post, or for a rumour while rumours are locked (plain news is never
   * locked). A repeated request id returns the first item, not fresh.
   */
  post(type: "news" | "rumour", payload: unknown): { item: FeedItem; fresh: boolean } {
    return this.requests.once(type, payload, (requestId) => {
      if (type === "rumour") this.assertUnlocked("rumours");
      const { stockId, headline, body } = parsePost(payload, this.stockIds);
      const item: FeedItem = { id: randomUUID(), type, stockId, headline, body, postedAt: Date.now() };
      this.publish(item, [], { requestId });
      return { item };
    });
  }

  /** A market notice (a halt, a resume): type "market", no request id, pushed as one feed write. */
  announce(headline: string, stockId?: string): FeedItem {
    const item: FeedItem = { id: randomUUID(), type: "market", ...(stockId === undefined ? {} : { stockId }), headline, postedAt: Date.now() };
    this.publish(item, []);
    return item;
  }

  /**
   * Pays every holder of a company `shares x perShare`, and charges every short position the same
   * (free cash first, the rest to debt), applied to memory in one step with nothing awaited, then
   * queued with its feed item as one write naming no keys (only cash and debt change, so no company
   * is held as saving). With `preview: true` it only plans: nothing is applied, saved or
   * remembered, and the item is a draft. Throws FeedRejected while trading has not opened, for an
   * unknown company or a refused amount. A repeated request id returns the first outcome.
   */
  dividend(payload: unknown): DividendOutcome & { fresh: boolean } {
    if (isRecord(payload) && payload.preview === true) {
      this.assertUnlocked("dividends");
      parseRequestId(payload);
      return { ...this.planDividend(payload).outcome, fresh: false };
    }
    return this.requests.once("dividend", payload, (requestId) => {
      this.assertUnlocked("dividends");
      const { outcome, entities } = this.planDividend(payload as Record<string, unknown>);
      this.deps.entities.commit(entities);
      this.publish(outcome.item, entities, { requestId, credits: outcome.credits, preview: outcome.preview });
      return outcome;
    });
  }

  /** The round's lock as an organizer refusal, so every feed request reports through FeedRejected. */
  private assertUnlocked(feature: FeatureKey): void {
    try {
      this.deps.gates?.check(feature);
    } catch (error) {
      if (error instanceof OrderRejected) throw new FeedRejected(error.message);
      throw error;
    }
  }

  private planDividend(payload: Record<string, unknown>): { outcome: DividendOutcome; entities: Entity[] } {
    if (!this.deps.isTradingOpen()) throw new FeedRejected("Dividends are paid once trading has opened.");
    const company = typeof payload.stockId === "string" ? this.companies.get(payload.stockId) : undefined;
    if (!company) throw new FeedRejected("No such company.");
    const perShare = parsePerShare(payload.perShare, this.deps.lastPrice(company.id) ?? company.openingPrice);
    const resting = this.deps.resting();
    const { credits, shares, total, shorts, charged } = planDividend(
      this.deps.entities.all(), company.id, perShare, (entity) => availableTo(entity, resting).cash,
    );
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
        preview: { holders: credits.length - shorts, shares, total, shorts, charged },
      },
      entities: credits.map(({ entity }) => entity),
    };
  }

  /** Keeps the item and queues it, with any credited entities and its answer, as one write naming no keys. */
  private publish(item: FeedItem, credits: Entity[], answer?: FeedAnswer): void {
    this.items = [...this.items, item].slice(-FEED_RECENT_LIMIT);
    this.deps.writes.push({ feed: answer ? { item, credits, answer } : { item, credits } });
  }
}
