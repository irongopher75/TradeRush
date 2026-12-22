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

/** Some writes' changes as rows: each row once, in its state after the last of them. */
export function mergeWrites(writes: Write[]) {
  const orders = new Map<string, Order>();
  /** Orders saved by an earlier statement. */
  const updates = new Map<string, Order>();
  const trades: (Trade & { buyerEntityId: string; sellerEntityId: string; n: number })[] = [];
  const entities = new Map<string, { id: string; cash: number; debt: number }>();
  const positions = new Map<string, { id: string; stockId: string; quantity: number; averageCost: number }>();
  // A row inserted by a statement cannot also be updated by it, so a new order takes its later state.
  const change = (order: Order) => {
    const added = orders.get(order.id);
    if (added) orders.set(order.id, { ...added, filledQuantity: order.filledQuantity, status: order.status });
    else updates.set(order.id, order);
  };
  for (const write of writes) {
    if ("cancelled" in write) {
      change(write.cancelled);
      continue;
    }
    const { order, fills, counterparts, entities: touched } = write.placed;
    orders.set(order.id, order);
    for (const { trade, buyerEntityId, sellerEntityId } of fills) {
      trades.push({ ...trade, buyerEntityId, sellerEntityId, n: trades.length });
    }
    counterparts.forEach(change);
    for (const { id, cash, debt, holdings, averageCost } of touched) {
      const { stockId } = order;
      entities.set(id, { id, cash, debt });
      positions.set(`${id} ${stockId}`, {
        id, stockId, quantity: holdings[stockId] ?? 0, averageCost: averageCost[stockId] ?? 0,
      });
    }
  }
  return {
    orders: [...orders.values()],
    updates: [...updates.values()],
    trades,
    entities: [...entities.values()],
    positions: [...positions.values()],
  };
}

export const saveOrder = (placed: OrderWrite): Promise<void> => saveBatch([{ placed }]);

/**
 * Saves writes as ONE statement, so all of them are saved or none: orders, trades, the older orders
 * they changed, cash and debt, and positions. Missing older orders or entities fail the statement,
 * as `prisma.update` would. Timestamps are UTC, as Prisma writes them. If the first new order is
 * already saved (an earlier attempt committed, but its reply was lost), it writes nothing and
 * succeeds, so a retry must pass exactly the same writes.
 */
export async function saveBatch(writes: Write[]): Promise<void> {
  const now = new Date().toISOString();
  const merged = mergeWrites(writes);
  const input = JSON.stringify({
    orders: merged.orders.map((order) => ({
      ...order, price: order.price ?? null, createdAt: iso(order.createdAt), updatedAt: now,
    })),
    trades: merged.trades.map((trade) => ({ ...trade, executedAt: iso(trade.executedAt) })),
    updates: merged.updates.map(({ id, filledQuantity, status }) => ({ id, filledQuantity, status, updatedAt: now })),
    entities: merged.entities,
    positions: merged.positions,
  });
  // A timestamp(3) column reads an ISO string's wall time and ignores its Z, so these stay UTC.
  await prisma.$queryRaw`
    WITH input AS (
      SELECT ${input}::jsonb AS j
      -- Already saved: every part below reads from here, so then none of them writes.
      WHERE NOT EXISTS (SELECT 1 FROM "Order" WHERE "id" = ${merged.orders[0]?.id ?? null})
    ),
    new_orders AS (
      INSERT INTO "Order" ("id", "entityId", "stockId", "side", "type", "price", "quantity",
        "filledQuantity", "status", "createdAt", "updatedAt")
      SELECT o."id", o."entityId", o."stockId", o."side"::"OrderSide", o."type"::"OrderType", o."price",
        o."quantity", o."filledQuantity", o."status"::"OrderStatus", o."createdAt", o."updatedAt"
      FROM input, jsonb_to_recordset(j->'orders') AS o("id" text, "entityId" text, "stockId" text,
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
    updated AS (
      UPDATE "Order" AS row SET "filledQuantity" = c."filledQuantity",
        "status" = c."status"::"OrderStatus", "updatedAt" = c."updatedAt"
      FROM input, jsonb_to_recordset(j->'updates') AS c("id" text, "filledQuantity" int,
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
    held AS (
      INSERT INTO "Position" ("id", "entityId", "stockId", "quantity", "averageCost")
      SELECT gen_random_uuid()::text, p."id", p."stockId", p."quantity", p."averageCost"
      FROM input, jsonb_to_recordset(j->'positions') AS p("id" text, "stockId" text, "quantity" int,
        "averageCost" numeric(14,4))
      ON CONFLICT ("entityId", "stockId") DO UPDATE
        SET "quantity" = EXCLUDED."quantity", "averageCost" = EXCLUDED."averageCost"
    )
    -- Built from the counts, so the planner cannot raise it early: a failed cast fails the statement.
    SELECT CASE
      WHEN (SELECT count(*) FROM updated) = jsonb_array_length(j->'updates')
        AND (SELECT count(*) FROM ledgers) = jsonb_array_length(j->'entities') THEN 1
      ELSE ('order write matched ' || (SELECT count(*) FROM updated) || ' of '
        || jsonb_array_length(j->'updates') || ' counterpart orders and '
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
