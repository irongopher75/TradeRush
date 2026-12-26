import { prisma } from "../client.js";
import type { Trade } from "../../domain/engine/types.js";

type Row = Omit<Trade, "price" | "executedAt"> & { price: { toNumber(): number }; executedAt: Date };

/** The latest `limit` trades for one stock, oldest first, without those a restart has undone. */
export async function findRecent(stockId: string, limit: number): Promise<Trade[]> {
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT t."id", t."stockId", t."buyOrderId", t."sellOrderId", t."price", t."quantity", t."executedAt"
    FROM "Trade" t
    WHERE t."stockId" = ${stockId} AND NOT EXISTS (
      SELECT 1 FROM "EventLog" e
      WHERE e."type" = 'restart' AND e."payload"->'stocks' ? t."stockId"
        AND t."executedAt" > (e."payload"->>'from')::timestamp(3) AND t."executedAt" <= e."createdAt")
    ORDER BY t."seq" DESC
    LIMIT ${limit}`;
  return rows.reverse().map((row) => ({
    id: row.id,
    stockId: row.stockId,
    buyOrderId: row.buyOrderId,
    sellOrderId: row.sellOrderId,
    price: row.price.toNumber(),
    quantity: row.quantity,
    executedAt: row.executedAt.getTime(),
  }));
}
