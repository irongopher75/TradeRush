import { prisma } from "../client.js";
import type { Order, Trade } from "../../domain/engine/types.js";
import type { Entity } from "../../domain/entities/entity.js";

/** Everything one placed order changes, already settled in memory. */
export interface OrderWrite {
  order: Order;
  /** In match order. */
  fills: { trade: Trade; buyerEntityId: string; sellerEntityId: string }[];
  /** Each resting order it filled against, once, in its state after the order. */
  counterparts: Order[];
  /** Each entity it touched, once, in its final state. */
  entities: Entity[];
}

const iso = (ms: number) => new Date(ms).toISOString();

/** What the write queue saves: a placed order, or a cancel. */
export type Write = { placed: OrderWrite } | { cancelled: Order };

export const save = (write: Write): Promise<void> =>
  "placed" in write ? saveOrder(write.placed) : saveCancel(write.cancelled);

/**
 * Saves a placed order as ONE statement, so all of it is saved or none of it: the order, its
 * trades, the counterpart orders, cash and debt, and positions in the order's stock. Each part
 * touches different rows. Missing counterpart orders or entities fail the statement, as
 * `prisma.update` would. Timestamps are UTC, as Prisma writes them. If the order is already saved
 * (an earlier attempt committed, but its reply was lost), it writes nothing and succeeds.
 */
export async function saveOrder({ order, fills, counterparts, entities }: OrderWrite): Promise<void> {
  const now = new Date().toISOString();
  const input = JSON.stringify({
    order: { ...order, price: order.price ?? null, createdAt: iso(order.createdAt), updatedAt: now },
    trades: fills.map(({ trade, buyerEntityId, sellerEntityId }, n) => ({
      ...trade, buyerEntityId, sellerEntityId, executedAt: iso(trade.executedAt), n,
    })),
    counterparts: counterparts.map(({ id, filledQuantity, status }) => ({ id, filledQuantity, status, updatedAt: now })),
    entities: entities.map(({ id, cash, debt, holdings, averageCost }) => ({
      id, cash, debt, quantity: holdings[order.stockId] ?? 0, averageCost: averageCost[order.stockId] ?? 0,
    })),
  });
  // A timestamp(3) column reads an ISO string's wall time and ignores its Z, so these stay UTC.
  await prisma.$queryRaw`
    WITH input AS (
      SELECT ${input}::jsonb AS j
      -- Already saved: every part below reads from here, so then none of them writes.
      WHERE NOT EXISTS (SELECT 1 FROM "Order" WHERE "id" = ${order.id})
    ),
    new_order AS (
      INSERT INTO "Order" ("id", "entityId", "stockId", "side", "type", "price", "quantity",
        "filledQuantity", "status", "createdAt", "updatedAt")
      SELECT o."id", o."entityId", o."stockId", o."side"::"OrderSide", o."type"::"OrderType", o."price",
        o."quantity", o."filledQuantity", o."status"::"OrderStatus", o."createdAt", o."updatedAt"
      FROM input, jsonb_to_record(j->'order') AS o("id" text, "entityId" text, "stockId" text,
        "side" text, "type" text, "price" numeric(14,4), "quantity" int, "filledQuantity" int,
        "status" text, "createdAt" timestamp(3), "updatedAt" timestamp(3))
    ),
    new_trades AS (
      INSERT INTO "Trade" ("id", "stockId", "buyOrderId", "sellOrderId", "buyerEntityId",
        "sellerEntityId", "price", "quantity", "executedAt")
      SELECT t."id", t."stockId", t."buyOrderId", t."sellOrderId", t."buyerEntityId",
        t."sellerEntityId", t."price", t."quantity", t."executedAt"
      FROM input, jsonb_to_recordset(j->'trades') AS t("id" text, "stockId" text, "buyOrderId" text,
        "sellOrderId" text, "buyerEntityId" text, "sellerEntityId" text, "price" numeric(14,4),
        "quantity" int, "executedAt" timestamp(3), "n" int)
      -- seq is drawn as rows are inserted, so this keeps it in match order.
      ORDER BY t."n"
    ),
    filled AS (
      UPDATE "Order" AS row SET "filledQuantity" = c."filledQuantity",
        "status" = c."status"::"OrderStatus", "updatedAt" = c."updatedAt"
      FROM input, jsonb_to_recordset(j->'counterparts') AS c("id" text, "filledQuantity" int,
        "status" text, "updatedAt" timestamp(3))
      WHERE row."id" = c."id"
      RETURNING 1
    ),
    ledgers AS (
      UPDATE "Entity" AS row SET "cash" = e."cash", "debt" = e."debt"
      FROM input, jsonb_to_recordset(j->'entities') AS e("id" text, "cash" numeric(14,2), "debt" numeric(14,2))
      WHERE row."id" = e."id"
      RETURNING 1
    ),
    positions AS (
      INSERT INTO "Position" ("id", "entityId", "stockId", "quantity", "averageCost")
      SELECT gen_random_uuid()::text, e."id", j->'order'->>'stockId', e."quantity", e."averageCost"
      FROM input, jsonb_to_recordset(j->'entities') AS e("id" text, "quantity" int, "averageCost" numeric(14,4))
      ON CONFLICT ("entityId", "stockId") DO UPDATE
        SET "quantity" = EXCLUDED."quantity", "averageCost" = EXCLUDED."averageCost"
    )
    -- Built from the counts, so the planner cannot raise it early: a failed cast fails the statement.
    SELECT CASE
      WHEN (SELECT count(*) FROM filled) = jsonb_array_length(j->'counterparts')
        AND (SELECT count(*) FROM ledgers) = jsonb_array_length(j->'entities') THEN 1
      ELSE ('order write matched ' || (SELECT count(*) FROM filled) || ' of '
        || jsonb_array_length(j->'counterparts') || ' counterpart orders and '
        || (SELECT count(*) FROM ledgers) || ' of ' || jsonb_array_length(j->'entities') || ' entities')::int
    END AS ok
    FROM input`;
}

/** One statement. Fails if the order is missing. Saving it twice leaves the same row. */
export async function saveCancel(order: Order): Promise<void> {
  await prisma.order.update({
    where: { id: order.id },
    data: { filledQuantity: order.filledQuantity, status: order.status },
  });
}
