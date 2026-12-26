import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { FEED_RECENT_LIMIT, type FeedItem } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import * as feedRepo from "../../db/repositories/feedRepo.js";
import { NETWORK_TIMEOUT_MS } from "../fixtures.js";

describe("feed items saved in one statement", { timeout: NETWORK_TIMEOUT_MS }, () => {
  const saved: string[] = [];
  const created: string[] = [];

  afterEach(async () => {
    await prisma.eventLog.deleteMany({ where: { id: { in: saved.splice(0) } } });
    await prisma.entity.deleteMany({ where: { id: { in: created.splice(0) } } });
  }, NETWORK_TIMEOUT_MS);

  /** A new entity row, deleted afterwards. */
  async function entity(cash: number) {
    const id = `TEST-${randomUUID()}`;
    created.push(id);
    return entityRepo.create(id, "Test entity", cash);
  }

  const cashOf = async (ids: string[]) =>
    (await prisma.entity.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } })).map((row) =>
      row.cash.toNumber(),
    );

  afterAll(() => prisma.$disconnect());

  const answer = { requestId: "request-1" };

  /** A new item, with an id this test deletes afterwards. */
  function item(fields: Partial<FeedItem> = {}): FeedItem {
    const made: FeedItem = {
      id: `TEST-${randomUUID()}`, type: "news", headline: "Test headline", postedAt: Date.now(), ...fields,
    };
    saved.push(made.id);
    return made;
  }

  async function statements(run: () => Promise<unknown>): Promise<string[]> {
    const queries: string[] = [];
    prisma.$on("query", ({ query }) => queries.push(query));
    await run();
    // Prisma reports a query after the call that ran it has resolved.
    await vi.waitFor(() => expect(queries).not.toHaveLength(0));
    return queries;
  }

  it("saves the row with every field intact, and finds it again", async () => {
    const news = item({ stockId: "some-stock", body: "Body <b>as typed</b>", postedAt: 1_765_000_000_123 });

    expect(await statements(() => feedRepo.saveFeed({ item: news, credits: [], answer }))).toHaveLength(1);

    const row = await prisma.eventLog.findUniqueOrThrow({ where: { id: news.id } });
    expect(row).toMatchObject({
      type: "news",
      payload: { stockId: "some-stock", headline: "Test headline", body: "Body <b>as typed</b>", requestId: "request-1" },
      createdAt: new Date(1_765_000_000_123),
    });
    // Newest, so within the latest items whatever else the shared database holds.
    const rumour = item({ type: "rumour", postedAt: Date.now() + 60_000 });
    await feedRepo.saveFeed({ item: rumour, credits: [], answer });
    const recent = await feedRepo.findRecent(FEED_RECENT_LIMIT);
    expect(recent.at(-1)).toEqual({ item: rumour, answer });
  });

  it("changes nothing when the same item is saved again", async () => {
    const news = item();
    await feedRepo.saveFeed({ item: news, credits: [], answer });

    await feedRepo.saveFeed({ item: { ...news, headline: "Changed" }, credits: [], answer });

    const rows = await prisma.eventLog.findMany({ where: { id: news.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({ headline: "Test headline", requestId: "request-1" });
  });

  it("returns the latest items oldest first, ties broken by id", async () => {
    const at = Date.now() + 120_000;
    const items = [item({ postedAt: at - 1 }), item({ postedAt: at }), item({ postedAt: at })];
    for (const made of items) await feedRepo.saveFeed({ item: made, credits: [], answer });
    const [first, ...tied] = items;

    expect((await feedRepo.findRecent(3)).map((saved) => saved.item)).toEqual([
      first, ...tied.sort((a, b) => a.id.localeCompare(b.id)),
    ]);
  });

  it("saves a dividend's credits and its row in the same statement", async () => {
    const [a, b] = [await entity(1000), await entity(500.55)];
    const dividend = item({ type: "dividend", stockId: "some-stock", perShare: 0.1 });
    const credits = [{ ...a, cash: 1002 }, { ...b, cash: 501.55 }].sort((x, y) => x.id.localeCompare(y.id));

    const paid = { ...answer, credits: [{ entityId: a.id, amount: 2 }], preview: { holders: 1, shares: 20, total: 2, shorts: 0, charged: 0 } };
    expect(await statements(() => feedRepo.saveFeed({ item: dividend, credits, answer: paid }))).toHaveLength(1);

    expect(await cashOf([a.id, b.id])).toEqual(credits.map((credit) => credit.cash));
    const row = await prisma.eventLog.findUniqueOrThrow({ where: { id: dividend.id } });
    expect(row).toMatchObject({ type: "dividend", payload: { stockId: "some-stock", headline: "Test headline", perShare: 0.1 } });
    // Everything a retry after a restart must be answered with.
    expect((await feedRepo.findRecent(FEED_RECENT_LIMIT)).find((saved) => saved.item.id === dividend.id)).toEqual({
      item: dividend,
      answer: paid,
    });

    // Saved again after a lost reply, with cash since moved on by a trade: nothing is written back.
    await prisma.entity.update({ where: { id: a.id }, data: { cash: 900 } });
    await feedRepo.saveFeed({ item: dividend, credits, answer });
    expect((await cashOf([a.id]))[0]).toBe(900);
  });

  it("writes nothing at all when a credited entity is missing", async () => {
    const a = await entity(1000);
    const dividend = item({ type: "dividend", perShare: 1 });
    const missing = { ...a, id: `TEST-${randomUUID()}`, cash: 10 };

    await expect(feedRepo.saveFeed({ item: dividend, credits: [{ ...a, cash: 1010 }, missing], answer })).rejects.toThrow(
      /feed write matched 1 of 2 entities/,
    );

    expect(await cashOf([a.id])).toEqual([1000]);
    expect(await prisma.eventLog.count({ where: { id: dividend.id } })).toBe(0);
  });

  describe("ledger events", () => {
    /** A new ledger event, with an id this test deletes afterwards. */
    function event(details: Record<string, unknown>): feedRepo.LedgerEvent {
      const made: feedRepo.LedgerEvent = { id: `TEST-${randomUUID()}`, type: "loan", postedAt: Date.now(), details };
      saved.push(made.id);
      return made;
    }
    const ledgerOf = async (id: string) => {
      const row = await prisma.entity.findUniqueOrThrow({ where: { id } });
      return { cash: row.cash.toNumber(), debt: row.debt.toNumber() };
    };

    it("saves the row and the entity's cash and debt in one statement; repeating it changes nothing", async () => {
      const a = await entity(1000);
      const loan = event({ entityId: a.id, amount: 10_000 });
      const credits = [{ ...a, cash: 11_000, debt: 10_000 }];

      expect(await statements(() => feedRepo.saveFeed({ item: loan, credits }))).toHaveLength(1);

      expect(await ledgerOf(a.id)).toEqual({ cash: 11_000, debt: 10_000 });
      const row = await prisma.eventLog.findUniqueOrThrow({ where: { id: loan.id } });
      expect(row).toMatchObject({ type: "loan", payload: { entityId: a.id, amount: 10_000 }, createdAt: new Date(loan.postedAt) });

      // Saved again after a lost reply, with the ledger since moved on: nothing is written back.
      await prisma.entity.update({ where: { id: a.id }, data: { cash: 500, debt: 200 } });
      await feedRepo.saveFeed({ item: loan, credits });
      expect(await ledgerOf(a.id)).toEqual({ cash: 500, debt: 200 });
      expect(await prisma.eventLog.count({ where: { id: loan.id } })).toBe(1);
      // Not a feed item: the feed never reads it.
      expect((await feedRepo.findRecent(FEED_RECENT_LIMIT)).some((found) => found.item.id === loan.id)).toBe(false);
    });

    it("keeps the answer with the details", async () => {
      const interest = { ...event({ total: 20, debtors: 1 }), type: "interest" as const };
      await feedRepo.saveFeed({ item: interest, credits: [], answer: { requestId: "interest-1" } });
      const row = await prisma.eventLog.findUniqueOrThrow({ where: { id: interest.id } });
      expect(row.payload).toEqual({ total: 20, debtors: 1, requestId: "interest-1" });
    });

    it("writes nothing at all when the entity is missing", async () => {
      const loan = event({ amount: 1 });
      const missing = { id: `TEST-${randomUUID()}`, cash: 1, debt: 1, holdings: {}, averageCost: {} };

      await expect(feedRepo.saveFeed({ item: loan, credits: [missing] })).rejects.toThrow(/feed write matched 0 of 1 entities/);
      expect(await prisma.eventLog.count({ where: { id: loan.id } })).toBe(0);
    });

    it("saves a dividend's debt as well as its cash", async () => {
      const a = await entity(10);
      const dividend = item({ type: "dividend", stockId: "some-stock", perShare: 2.5 });
      await feedRepo.saveFeed({ item: dividend, credits: [{ ...a, cash: 0, debt: 15 }], answer });
      expect(await ledgerOf(a.id)).toEqual({ cash: 0, debt: 15 });
    });

    it("finds the payload of the newest row of one type", async () => {
      const at = Date.now() + 240_000;
      const [older, newer] = [true, false].map((on, n) => ({ ...event({ on }), type: "margin_switch" as const, postedAt: at + n }));
      // Saved newest first, so the answer cannot be the order of saving.
      await feedRepo.saveFeed({ item: newer!, credits: [], answer: { requestId: "switch-b" } });
      await feedRepo.saveFeed({ item: older!, credits: [], answer: { requestId: "switch-a" } });

      expect(await feedRepo.findLatest("margin_switch")).toEqual({ on: false, requestId: "switch-b" });
    });

    it("finds the answers of one type, oldest first, skipping rows saved without one", async () => {
      const at = Date.now() + 180_000;
      const charged = [1, 2].map((n) => ({ ...event({ total: n, debtors: 1 }), type: "interest" as const, postedAt: at + n }));
      await feedRepo.saveFeed({ item: charged[0]!, credits: [], answer: { requestId: "interest-a" } });
      await feedRepo.saveFeed({ item: { ...event({ total: 9, debtors: 9 }), type: "interest", postedAt: at + 3 }, credits: [] });
      await feedRepo.saveFeed({ item: charged[1]!, credits: [], answer: { requestId: "interest-b" } });
      await feedRepo.saveFeed({ item: { ...event({ amount: 1 }), postedAt: at + 4 }, credits: [] });

      expect(await feedRepo.findAnswers("interest", 3)).toEqual([
        { requestId: "interest-a", answer: { total: 1, debtors: 1 } },
        { requestId: "interest-b", answer: { total: 2, debtors: 1 } },
      ]);
    });
  });
});
