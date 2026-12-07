import type { Prisma } from "@prisma/client";
import { prisma } from "../client.js";
import type { Trade } from "../../domain/engine/types.js";

/** Unexecuted — batched into a caller's own `prisma.$transaction([...])`. */
export function buildCreate(
  trade: Trade,
  buyerEntityId: string,
  sellerEntityId: string,
): Prisma.PrismaPromise<unknown> {
  return prisma.trade.create({
    data: { ...trade, buyerEntityId, sellerEntityId, executedAt: new Date(trade.executedAt) },
  });
}

/** The latest `limit` trades for one stock, oldest first. */
export async function findRecent(stockId: string, limit: number): Promise<Trade[]> {
  const rows = await prisma.trade.findMany({
    where: { stockId },
    orderBy: [{ executedAt: "desc" }, { id: "desc" }],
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
