import { prisma } from "../client.js";
import type { Entity } from "../../domain/entities/entity.js";
import type { Share } from "../../domain/entities/merge.js";

/** What a merge or split row records: enough to rebuild membership at boot. */
export interface GroupPayload {
  groupId: string;
  /** The captain's own ledger id. */
  captain: string;
  /** In joining order, the captain first. */
  members: Share[];
}

/** A merge or split, already applied in memory: every ledger it changed, in its state after. */
export interface GroupWrite {
  /** The EventLog row's id. */
  id: string;
  type: "merge" | "split";
  postedAt: number;
  /** The group ledger's name, used only when it is created. */
  name: string;
  /** Created by a merge, emptied by a split. */
  group: Entity;
  /** Existing ledgers: the members' own, and any group a merge empties. */
  ledgers: Entity[];
  payload: GroupPayload;
}

export interface Team {
  entityId: string;
  name: string;
  teamCode: string;
}

/**
 * Saves a merge or split as ONE statement, so all of it is saved or none of it: the group's `Entity`
 * (created, or its cash and debt set), the cash and debt of every other ledger named, every position
 * of every ledger named, and the `EventLog` row. A missing ledger fails the statement. If the row is
 * already saved (an earlier attempt committed, but its reply was lost), it writes nothing and succeeds.
 */
export async function saveGroup({ id, type, postedAt, name, group, ledgers, payload }: GroupWrite): Promise<void> {
  const input = JSON.stringify({
    id,
    type,
    payload,
    createdAt: new Date(postedAt).toISOString(),
    group: { id: group.id, name, cash: group.cash, debt: group.debt },
    ledgers: ledgers.map(({ id: entityId, cash, debt }) => ({ id: entityId, cash, debt })),
    positions: [group, ...ledgers].flatMap(({ id: entityId, holdings, averageCost }) =>
      Object.entries(holdings).map(([stockId, quantity]) => ({ entityId, stockId, quantity, averageCost: averageCost[stockId] ?? 0 })),
    ),
  });
  // A timestamp(3) column reads an ISO string's wall time and ignores its Z, so this stays UTC.
  // The group's positions may reference its row inserted by this same statement: foreign keys are
  // checked once the statement ends.
  await prisma.$queryRaw`
    WITH input AS (
      SELECT ${input}::jsonb AS j
      -- Already saved: every part below reads from here, so then none of them writes.
      WHERE NOT EXISTS (SELECT 1 FROM "EventLog" WHERE "id" = ${id})
    ),
    logged AS (
      INSERT INTO "EventLog" ("id", "type", "payload", "createdAt")
      SELECT j->>'id', j->>'type', j->'payload', (j->>'createdAt')::timestamp(3)
      FROM input
    ),
    grouped AS (
      INSERT INTO "Entity" ("id", "name", "cash", "debt")
      SELECT g."id", g."name", g."cash", g."debt"
      FROM input, jsonb_to_record(j->'group') AS g("id" text, "name" text, "cash" numeric(14,2), "debt" numeric(14,2))
      ON CONFLICT ("id") DO UPDATE SET "cash" = EXCLUDED."cash", "debt" = EXCLUDED."debt"
    ),
    ledgers AS (
      UPDATE "Entity" AS row SET "cash" = e."cash", "debt" = e."debt"
      FROM input, jsonb_to_recordset(j->'ledgers') AS e("id" text, "cash" numeric(14,2), "debt" numeric(14,2))
      WHERE row."id" = e."id"
      RETURNING 1
    ),
    positions AS (
      INSERT INTO "Position" ("id", "entityId", "stockId", "quantity", "averageCost")
      SELECT gen_random_uuid()::text, p."entityId", p."stockId", p."quantity", p."averageCost"
      FROM input, jsonb_to_recordset(j->'positions') AS p("entityId" text, "stockId" text, "quantity" int, "averageCost" numeric(14,4))
      ON CONFLICT ("entityId", "stockId") DO UPDATE
        SET "quantity" = EXCLUDED."quantity", "averageCost" = EXCLUDED."averageCost"
    )
    -- Built from the count, so the planner cannot raise it early: a failed cast fails the statement.
    SELECT CASE
      WHEN (SELECT count(*) FROM ledgers) = jsonb_array_length(j->'ledgers') THEN 1
      ELSE ('group write matched ' || (SELECT count(*) FROM ledgers) || ' of '
        || jsonb_array_length(j->'ledgers') || ' ledgers')::int
    END AS ok
    FROM input`;
}

/** Every row that changed membership (a merge, a split or a restart), oldest first, ties broken by id. */
export async function findGroupEvents(): Promise<{ id: string; type: string; payload: unknown }[]> {
  return prisma.eventLog.findMany({
    where: { type: { in: ["merge", "split", "restart"] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, type: true, payload: true },
  });
}

/** Every participant team with a ledger: bots and organizers have no such login. */
export async function findTeams(): Promise<Team[]> {
  const users = await prisma.user.findMany({
    where: { role: "participant", entityId: { not: null } },
    select: { teamCode: true, entityId: true, entity: { select: { name: true } } },
  });
  return users.flatMap(({ teamCode, entityId, entity }) => (entityId && entity ? [{ entityId, name: entity.name, teamCode }] : []));
}

/** The participant team with this code, or null. */
export async function findTeam(teamCode: string): Promise<Team | null> {
  const user = await prisma.user.findUnique({
    where: { teamCode },
    select: { role: true, entityId: true, entity: { select: { name: true } } },
  });
  return user?.role === "participant" && user.entityId && user.entity
    ? { entityId: user.entityId, name: user.entity.name, teamCode }
    : null;
}
