import { prisma } from "../client.js";
import type { Entity } from "../../domain/entities/entity.js";
import type { GroupPayload } from "./groupRepo.js";

/** A restart, already applied in memory: every ledger it put back, in its state after. */
export interface RestartWrite {
  /** The EventLog row's id. */
  id: string;
  /** The end of the undone stretch. */
  postedAt: number;
  ledgers: Entity[];
  payload: {
    /** The session restarted; 0 is the whole event. */
    session: number;
    /** The start of the undone stretch: trades after it and up to `postedAt` are hidden. */
    from: string;
    stocks: string[];
    groups: GroupPayload[];
  };
}

/**
 * Saves a restart as ONE statement: the cash, debt and positions of every ledger named, and the
 * `EventLog` row that hides the undone trades. A missing ledger fails the statement. If the row is
 * already saved (an earlier attempt committed, but its reply was lost), it writes nothing and succeeds.
 */
export async function saveRestart({ id, postedAt, ledgers, payload }: RestartWrite): Promise<void> {
  const input = JSON.stringify({
    id,
    payload,
    createdAt: new Date(postedAt).toISOString(),
    ledgers: ledgers.map(({ id: entityId, cash, debt }) => ({ id: entityId, cash, debt })),
    positions: ledgers.flatMap(({ id: entityId, holdings, averageCost }) =>
      Object.entries(holdings).map(([stockId, quantity]) => ({ entityId, stockId, quantity, averageCost: averageCost[stockId] ?? 0 })),
    ),
  });
  // A timestamp(3) column reads an ISO string's wall time and ignores its Z, so this stays UTC.
  await prisma.$queryRaw`
    WITH input AS (
      SELECT ${input}::jsonb AS j
      WHERE NOT EXISTS (SELECT 1 FROM "EventLog" WHERE "id" = ${id})
    ),
    logged AS (
      INSERT INTO "EventLog" ("id", "type", "payload", "createdAt")
      SELECT j->>'id', 'restart', j->'payload', (j->>'createdAt')::timestamp(3)
      FROM input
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
      ELSE ('restart write matched ' || (SELECT count(*) FROM ledgers) || ' of '
        || jsonb_array_length(j->'ledgers') || ' ledgers')::int
    END AS ok
    FROM input`;
}

/** Every session starting point and restart, oldest first, ties broken by id. */
export async function findHistory(): Promise<{ id: string; type: string; payload: unknown; createdAt: Date }[]> {
  return prisma.eventLog.findMany({
    where: { type: { in: ["checkpoint", "restart"] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, type: true, payload: true, createdAt: true },
  });
}
