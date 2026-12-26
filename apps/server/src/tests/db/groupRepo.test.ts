import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { FeedItem } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import { toDomainEntity } from "../../db/repositories/entityRepo.js";
import * as groupRepo from "../../db/repositories/groupRepo.js";
import * as saveWrite from "../../db/repositories/saveWrite.js";
import { EntityService } from "../../services/entityService.js";
import type { FeedService } from "../../services/feedService.js";
import { GroupService } from "../../services/groupService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

type Market = Awaited<ReturnType<typeof createMarket>>;
const TEAMS = ["Alpha", "Bravo", "Charlie"] as const;

/** Announcements stay in memory: no feed row is written. */
const feed = {
  announce: (headline: string): FeedItem => ({ id: randomUUID(), type: "market", headline, postedAt: Date.now() }),
} as unknown as FeedService;

/**
 * The shared database: the fixture's TEST- stock and entities, the group ledgers the merges create,
 * and their merge and split EventLog rows, all deleted by id afterwards, so no real boot replays one.
 * No break row is saved.
 */
describe("merges and splits saved and replayed", { timeout: NETWORK_TIMEOUT_MS * 3 }, () => {
  let market: Market | undefined;
  const events: string[] = [];
  const groupIds: string[] = [];

  afterEach(async () => {
    await market?.writes.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: events.splice(0) } } });
    await market?.cleanup();
    await prisma.position.deleteMany({ where: { entityId: { in: groupIds } } });
    await prisma.entity.deleteMany({ where: { id: { in: groupIds.splice(0) } } });
    market = undefined;
  }, NETWORK_TIMEOUT_MS);

  afterAll(() => prisma.$disconnect());

  function services(m: Market, entities = m.entities) {
    const groups = new GroupService({
      feed, writes: m.writes, requests: new RequestMemory(), isTradingOpen: () => true,
      entities, orders: m.orders, priceOf: () => 100, inCall: () => false,
    });
    groups.loadTeams(TEAMS.map((name) => ({ entityId: m.ids[name]!, name, teamCode: name.toLowerCase() })));
    return groups;
  }

  /** A market of three teams whose group writes are recorded for cleanup. */
  async function build(write: (entry: saveWrite.Write) => Promise<void> = saveWrite.save) {
    market = await createMarket(
      [{ name: "Alpha", cash: 1000.03, shares: 7 }, { name: "Bravo", cash: 500, shares: 3 }, { name: "Charlie", cash: 250.01, shares: 0 }],
      () => true,
      write,
    );
    const push = market.writes.push.bind(market.writes);
    market.writes.push = (entry, keys) => {
      // The break's row is never saved: the server reads the newest one at boot, whoever wrote it.
      if ("feed" in entry) return;
      if ("group" in entry) {
        events.push(entry.group.id);
        if (entry.group.type === "merge") groupIds.push(entry.group.group.id);
      }
      push(entry, keys);
    };
    const groups = services(market);
    groups.setBreak({ requestId: randomUUID(), on: true });
    return { m: market, groups };
  }

  async function merge(groups: GroupService, m: Market, from: string, to: string) {
    await groups.invite(m.ids[from]!, to);
    groups.respond(m.ids[to]!, groups.state(m.ids[to]!).invites.at(-1)!.id, true);
  }

  /** A new server: ledgers read back from the database, membership from this test's saved rows. */
  async function restart(m: Market) {
    await m.writes.flush();
    const entities = new EntityService();
    const rows = await prisma.entity.findMany({ where: { id: { in: [...Object.values(m.ids), ...groupIds] } }, include: { positions: true } });
    rows.forEach((row) => entities.hydrate(toDomainEntity(row)));
    const groups = services(m, entities);
    groups.replay((await groupRepo.findGroupEvents()).filter((row) => events.includes(row.id)));
    return { entities, groups };
  }

  /** The restarted server agrees with the running one on every ledger and every team's group. */
  async function expectSameAfterRestart(m: Market, live: GroupService) {
    const restored = await restart(m);
    for (const id of [...Object.values(m.ids), ...groupIds]) {
      expect(restored.entities.get(id)).toEqual(m.entities.get(id));
    }
    for (const id of Object.values(m.ids)) {
      expect(restored.groups.ledgerOf(id)).toBe(live.ledgerOf(id));
      const { captain, isCaptain, members } = live.state(id);
      expect(restored.groups.state(id)).toMatchObject({ captain, isCaptain, members });
    }
  }

  it("saves a merge as one statement, again changes nothing, and a missing ledger writes nothing", async () => {
    const { m } = await build();
    const groupId = `TEST-group-${randomUUID()}`;
    groupIds.push(groupId);
    const eventId = `TEST-${randomUUID()}`;
    events.push(eventId);
    const write: groupRepo.GroupWrite = {
      id: eventId,
      type: "merge",
      postedAt: 1_765_000_000_123,
      name: "Group of Alpha",
      group: { id: groupId, cash: 1500.03, debt: 0, holdings: { [m.stockId]: 10 }, averageCost: { [m.stockId]: 100 } },
      ledgers: ["Alpha", "Bravo"].map((name) => ({ id: m.ids[name]!, cash: 0, debt: 0, holdings: { [m.stockId]: 0 }, averageCost: { [m.stockId]: 0 } })),
      payload: { groupId, captain: m.ids.Alpha!, members: [{ entityId: m.ids.Alpha!, share: 0.75 }, { entityId: m.ids.Bravo!, share: 0.25 }] },
    };
    const queries: string[] = [];
    prisma.$on("query", ({ query }) => queries.push(query));
    await groupRepo.saveGroup(write);
    // Prisma reports a query after the call that ran it has resolved.
    await vi.waitFor(() => expect(queries).not.toHaveLength(0));
    expect(queries).toHaveLength(1);

    const read = async () => ({
      ledgers: await prisma.entity.findMany({ where: { id: { in: [groupId, m.ids.Alpha!, m.ids.Bravo!] } }, include: { positions: true }, orderBy: { id: "asc" } }),
      event: await prisma.eventLog.findUniqueOrThrow({ where: { id: eventId } }),
    });
    const saved = await read();
    expect(saved.ledgers.map(toDomainEntity)).toEqual(expect.arrayContaining([write.group, ...write.ledgers]));
    expect(saved.ledgers.find((row) => row.id === groupId)!.name).toBe("Group of Alpha");
    expect(saved.event).toMatchObject({ type: "merge", payload: write.payload, createdAt: new Date(1_765_000_000_123) });

    await groupRepo.saveGroup({ ...write, group: { ...write.group, cash: 1 } });
    expect(await read()).toEqual(saved);

    const missing = `TEST-${randomUUID()}`;
    await expect(groupRepo.saveGroup({ ...write, id: missing, ledgers: [{ ...write.ledgers[0]!, id: `TEST-missing-${randomUUID()}` }] })).rejects.toThrow();
    expect(await prisma.eventLog.findUnique({ where: { id: missing } })).toBeNull();
  });

  it("saves a merge whose write fails once before saving, and a split whose reply is lost once, exactly once each", async () => {
    let failures = 0;
    const write = async (entry: saveWrite.Write) => {
      if ("group" in entry && failures === 0) {
        failures += 1;
        throw new Error("connection lost");
      }
      if ("group" in entry && entry.group.type === "split" && failures === 1) {
        failures += 1;
        await saveWrite.save(entry);
        throw new Error("reply lost");
      }
      return saveWrite.save(entry);
    };
    const { m, groups } = await build(write);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await merge(groups, m, "Alpha", "Bravo");
    await m.writes.flush();
    await expectSameAfterRestart(m, groups);
    groups.split(m.ids.Alpha!, "split-1");
    await m.writes.flush();
    expect(failures).toBe(2);
    await expectSameAfterRestart(m, groups);
    expect(await prisma.eventLog.count({ where: { id: { in: [...events] } } })).toBe(2);
    vi.restoreAllMocks();
  });

  it("rebuilds membership and ledgers after a merge, a merge again, and a split", async () => {
    const { m, groups } = await build();
    const start = m.entities.all();
    const sum = (key: "cash" | "debt") => m.entities.all().reduce((total, e) => total + Math.round(e[key] * 100), 0);
    const cash = sum("cash");

    await merge(groups, m, "Alpha", "Bravo");
    await expectSameAfterRestart(m, groups);
    await merge(groups, m, "Charlie", "Alpha");
    expect(groups.memberCount(groups.ledgerOf(m.ids.Alpha!))).toBe(3);
    await expectSameAfterRestart(m, groups);
    const restored = await restart(m);
    expect(restored.groups.state(m.ids.Bravo!)).toMatchObject({ captain: "Charlie", isCaptain: false });

    groups.split(m.ids.Charlie!, "split-1");
    await expectSameAfterRestart(m, groups);
    expect(Object.values(m.ids).map((id) => groups.ledgerOf(id))).toEqual(Object.values(m.ids));
    expect(sum("cash")).toBe(cash);
    const shares = m.entities.all().reduce((total, e) => total + (e.holdings[m.stockId] ?? 0), 0);
    expect(shares).toBe(start.reduce((total, e) => total + (e.holdings[m.stockId] ?? 0), 0));
  });
});
