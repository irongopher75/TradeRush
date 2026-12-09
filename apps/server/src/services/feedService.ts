import { randomUUID } from "node:crypto";
import { FEED_RECENT_LIMIT, type Company, type FeedItem } from "@trade-rush/shared";
import type { Write } from "../db/repositories/saveWrite.js";
import type { Entity } from "../domain/entities/entity.js";
import { parsePost, parseRequestId } from "../domain/market/news.js";
import type { EntityService } from "./entityService.js";
import type { WriteQueue } from "./writeQueue.js";

/** Organizer requests remembered, so a retry of one of these is answered rather than acted on again. */
const REMEMBERED_REQUESTS = 200;

/**
 * The feed of news, rumours and dividends. Keeps the latest items in memory, assigns ids and times,
 * and hands each item to the write queue, answering without waiting for the save. Nothing here
 * awaits, so each request runs whole between two orders. An item touches no book, trade or price.
 */
export class FeedService {
  private items: FeedItem[] = [];
  /** By request kind and id, in arrival order: what the first request with that id answered. */
  private answered = new Map<string, object>();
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
    this.stockIds = new Set(deps.companies.map((company) => company.id));
  }

  /** At boot: the saved items, oldest first. */
  load(items: FeedItem[]): void {
    this.items = items.slice(-FEED_RECENT_LIMIT);
  }

  /** Up to FEED_RECENT_LIMIT items, oldest first. */
  recent(): FeedItem[] {
    return [...this.items];
  }

  /** Throws FeedRejected for a bad post. A repeated request id returns the first item, not fresh. */
  post(type: "news" | "rumour", payload: unknown): { item: FeedItem; fresh: boolean } {
    return this.once(type, payload, () => {
      const { stockId, headline, body } = parsePost(payload, this.stockIds);
      const item: FeedItem = { id: randomUUID(), type, stockId, headline, body, postedAt: Date.now() };
      this.publish(item, []);
      return { item };
    });
  }

  /**
   * Runs `act` unless a request of this kind with the same id has already succeeded, in which case
   * its first answer is returned. Looked up before anything is checked, so a retry gets the first
   * answer even if the same request would now be refused. A refusal is not remembered.
   */
  private once<T extends object>(kind: string, payload: unknown, act: () => T): T & { fresh: boolean } {
    const key = `${kind}:${parseRequestId(payload)}`;
    const first = this.answered.get(key) as T | undefined;
    if (first) return { ...first, fresh: false };
    const answer = act();
    this.answered.set(key, answer);
    if (this.answered.size > REMEMBERED_REQUESTS) this.answered.delete(this.answered.keys().next().value!);
    return { ...answer, fresh: true };
  }

  /** Keeps the item and queues it, with any credited entities, as one write naming no keys. */
  private publish(item: FeedItem, credits: Entity[]): void {
    this.items = [...this.items, item].slice(-FEED_RECENT_LIMIT);
    this.deps.writes.push({ feed: { item, credits } });
  }
}
