import type { Prisma } from "@prisma/client";
import { prisma } from "../client.js";
import type { Trade, Order } from "../../domain/engine/types.js";
import type { Entity } from "../../domain/entities/entity.js";

/**
 * Builds (but does not execute) the writes for one trade's settlement: the
 * trade row, both orders' fill state, and both entities' cash + holdings.
 * Unexecuted — a caller batches these, across every trade one incoming
 * order generated, into a single `prisma.$transaction([...])` alongside
 * the order writes, so the whole order submission commits atomically or
 * not at all.
 */
export function buildTradeSettlementWrites(params: {
  trade: Trade;
  buyerEntityId: string;
  sellerEntityId: string;
  buyOrder: Order;
  sellOrder: Order;
  buyer: Entity;
  seller: Entity;
}): Prisma.PrismaPromise<unknown>[] {
  const { trade, buyerEntityId, sellerEntityId, buyOrder, sellOrder, buyer, seller } = params;

  return [
    prisma.trade.create({
      data: {
        id: trade.id,
        stockId: trade.stockId,
        buyOrderId: trade.buyOrderId,
        sellOrderId: trade.sellOrderId,
        buyerEntityId,
        sellerEntityId,
        price: trade.price,
        quantity: trade.quantity,
        executedAt: new Date(trade.executedAt),
      },
    }),
    prisma.order.update({
      where: { id: buyOrder.id },
      data: { filledQuantity: buyOrder.filledQuantity, status: buyOrder.status },
    }),
    prisma.order.update({
      where: { id: sellOrder.id },
      data: { filledQuantity: sellOrder.filledQuantity, status: sellOrder.status },
    }),
    prisma.entity.update({ where: { id: buyerEntityId }, data: { cash: buyer.cash, debt: buyer.debt } }),
    prisma.entity.update({
      where: { id: sellerEntityId },
      data: { cash: seller.cash, debt: seller.debt },
    }),
    prisma.position.upsert({
      where: { entityId_stockId: { entityId: buyerEntityId, stockId: trade.stockId } },
      create: { entityId: buyerEntityId, stockId: trade.stockId, quantity: buyer.holdings[trade.stockId] ?? 0 },
      update: { quantity: buyer.holdings[trade.stockId] ?? 0 },
    }),
    prisma.position.upsert({
      where: { entityId_stockId: { entityId: sellerEntityId, stockId: trade.stockId } },
      create: {
        entityId: sellerEntityId,
        stockId: trade.stockId,
        quantity: seller.holdings[trade.stockId] ?? 0,
      },
      update: { quantity: seller.holdings[trade.stockId] ?? 0 },
    }),
  ];
}
