import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { FEED_RECENT_LIMIT, type FeedItem } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import * as feedRepo from "../../db/repositories/feedRepo.js";
import { NETWORK_TIMEOUT_MS } from "../fixtures.js";

describe("feed items saved in one statement", { timeout: NETWORK_TIMEOUT_MS }, () => {
  const saved: string[] = [];

  afterEach(async () => {
    await prisma.eventLog.deleteMany({ where: { id: { in: saved.splice(0) } } });
  }, NETWORK_TIMEOUT_MS);

  afterAll(() => prisma.$disconnect());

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
    return queries;
  }

  it("saves the row with every field intact, and finds it again", async () => {
    const news = item({ stockId: "some-stock", body: "Body <b>as typed</b>", postedAt: 1_765_000_000_123 });

    expect(await statements(() => feedRepo.saveFeed({ item: news, credits: [] }))).toHaveLength(1);

    const row = await prisma.eventLog.findUniqueOrThrow({ where: { id: news.id } });
    expect(row).toMatchObject({
      type: "news",
      payload: { stockId: "some-stock", headline: "Test headline", body: "Body <b>as typed</b>" },
      createdAt: new Date(1_765_000_000_123),
    });
    // Newest, so within the latest items whatever else the shared database holds.
    const rumour = item({ type: "rumour", postedAt: Date.now() + 60_000 });
    await feedRepo.saveFeed({ item: rumour, credits: [] });
    const recent = await feedRepo.findRecent(FEED_RECENT_LIMIT);
    expect(recent.at(-1)).toEqual(rumour);
  });

  it("changes nothing when the same item is saved again", async () => {
    const news = item();
    await feedRepo.saveFeed({ item: news, credits: [] });

    await feedRepo.saveFeed({ item: { ...news, headline: "Changed" }, credits: [] });

    const rows = await prisma.eventLog.findMany({ where: { id: news.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({ headline: "Test headline" });
  });

  it("returns the latest items oldest first, ties broken by id", async () => {
    const at = Date.now() + 120_000;
    const items = [item({ postedAt: at - 1 }), item({ postedAt: at }), item({ postedAt: at })];
    for (const made of items) await feedRepo.saveFeed({ item: made, credits: [] });
    const [first, ...tied] = items;

    expect(await feedRepo.findRecent(3)).toEqual([first, ...tied.sort((a, b) => a.id.localeCompare(b.id))]);
  });
});
