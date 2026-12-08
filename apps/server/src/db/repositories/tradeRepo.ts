import { prisma } from "../client.js";
import type { Trade } from "../../domain/engine/types.js";

/** The latest `limit` trades for one stock, oldest first. */
export async function findRecent(stockId: string, limit: number): Promise<Trade[]> {
  const rows = await prisma.trade.findMany({
    where: { stockId },
    orderBy: { seq: "desc" },
    take: limit,
  });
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
