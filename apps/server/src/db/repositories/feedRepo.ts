import type { DividendPreview, FeedItem, FeedType } from "@trade-rush/shared";
import { prisma } from "../client.js";
import type { Entity } from "../../domain/entities/entity.js";
import type { LedgerEventType } from "../../config/constants.js";

/** How the request that made an item was answered, kept so a retry after a restart gets it again. */
export interface FeedAnswer {
  requestId: string;
  /** Dividends only. */
  credits?: { entityId: string; amount: number }[];
  preview?: DividendPreview;
}

/** A change to cash or debt that is not a feed item (a loan, a repayment, interest): kept for audit only. */
export interface LedgerEvent {
  id: string;
  type: LedgerEventType;
  postedAt: number;
  details: Record<string, unknown>;
}

/**
 * One feed item or ledger event, with its answer if a request made it, and each entity whose cash
 * or debt it changed, in its state after the change.
 */
export interface FeedWrite {
  item: FeedItem | LedgerEvent;
  credits: Entity[];
  answer?: FeedAnswer;
}

const FEED_TYPES: FeedType[] = ["news", "rumour", "dividend", "market"];

/**
 * Saves a feed item or ledger event as ONE statement, so all of it is saved or none of it: its
 * `EventLog` row and the cash and debt of every credited entity (absolute values, as in memory). A
 * missing entity fails the statement. If the row is already saved (an earlier attempt committed, but
 * its reply was lost), it writes nothing and succeeds.
 */
export async function saveFeed({ item, credits, answer }: FeedWrite): Promise<void> {
  const { id, type, postedAt, ...rest } = item;
  const fields = "details" in rest ? rest.details : rest;
  const input = JSON.stringify({
    id,
    type,
    payload: { ...fields, ...answer },
    createdAt: new Date(postedAt).toISOString(),
    credits: credits.map(({ id: entityId, cash, debt }) => ({ id: entityId, cash, debt })),
  });
  // A timestamp(3) column reads an ISO string's wall time and ignores its Z, so this stays UTC.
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
    credited AS (
      UPDATE "Entity" AS row SET "cash" = c."cash", "debt" = c."debt"
      FROM input, jsonb_to_recordset(j->'credits') AS c("id" text, "cash" numeric(14,2), "debt" numeric(14,2))
      WHERE row."id" = c."id"
      RETURNING 1
    )
    -- Built from the count, so the planner cannot raise it early: a failed cast fails the statement.
    SELECT CASE
      WHEN (SELECT count(*) FROM credited) = jsonb_array_length(j->'credits') THEN 1
      ELSE ('feed write matched ' || (SELECT count(*) FROM credited) || ' of '
        || jsonb_array_length(j->'credits') || ' entities')::int
    END AS ok
    FROM input`;
}

/** The latest `limit` feed items, oldest first, each with its answer (absent on rows saved without one). */
export async function findRecent(limit: number): Promise<{ item: FeedItem; answer?: FeedAnswer }[]> {
  const rows = await prisma.eventLog.findMany({
    where: { type: { in: FEED_TYPES } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
  });
  return rows.reverse().map(({ id, type, payload, createdAt }) => {
    const { requestId, credits, preview, ...fields } = payload as unknown as Omit<FeedItem, "id" | "type" | "postedAt"> &
      Partial<FeedAnswer>;
    const item: FeedItem = { ...fields, id, type: type as FeedType, postedAt: createdAt.getTime() };
    return requestId === undefined ? { item } : { item, answer: { requestId, credits, preview } };
  });
}

/** The latest `limit` answers to requests that made a ledger event of this type, oldest first. */
export async function findAnswers(
  type: LedgerEventType,
  limit: number,
): Promise<{ requestId: string; answer: object }[]> {
  const rows = await prisma.eventLog.findMany({
    where: { type },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
  });
  return rows.reverse().flatMap(({ payload }) => {
    const { requestId, ...answer } = payload as Record<string, unknown>;
    return typeof requestId === "string" ? [{ requestId, answer }] : [];
  });
}

/** Every suspension and reinstatement, oldest first, ties broken by id. */
export async function findSuspensions(): Promise<{ type: string; payload: unknown }[]> {
  return prisma.eventLog.findMany({
    where: { type: { in: ["suspend", "reinstate"] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { type: true, payload: true },
  });
}

/** The payload of the newest row of this type, or null when there is none. */
export async function findLatest(type: LedgerEventType): Promise<Record<string, unknown> | null> {
  const row = await prisma.eventLog.findFirst({ where: { type }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  return row ? (row.payload as Record<string, unknown>) : null;
}
