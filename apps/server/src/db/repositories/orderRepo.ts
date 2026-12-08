import type { Prisma } from "@prisma/client";
import { prisma } from "../client.js";
import type { Order } from "../../domain/engine/types.js";

function toDomainOrder(row: {
  id: string;
  entityId: string;
  stockId: string;
  side: string;
  type: string;
  price: { toNumber(): number } | null;
  quantity: number;
  filledQuantity: number;
  status: string;
  createdAt: Date;
}): Order {
  return {
    id: row.id,
    entityId: row.entityId,
    stockId: row.stockId,
    side: row.side as Order["side"],
    type: row.type as Order["type"],
    price: row.price?.toNumber(),
    quantity: row.quantity,
    filledQuantity: row.filledQuantity,
    status: row.status as Order["status"],
    createdAt: row.createdAt.getTime(),
  };
}

/** Unexecuted — batched into a caller's own `prisma.$transaction([...])`. */
export function buildCreate(order: Order): Prisma.PrismaPromise<unknown> {
  return prisma.order.create({
    data: {
      id: order.id,
      entityId: order.entityId,
      stockId: order.stockId,
      side: order.side,
      type: order.type,
      price: order.price,
      quantity: order.quantity,
      filledQuantity: order.filledQuantity,
      status: order.status,
      createdAt: new Date(order.createdAt),
    },
  });
}

/** Unexecuted when batched; awaiting it directly runs it on its own. */
export function buildFillUpdate(order: Order): Prisma.PrismaPromise<unknown> {
  return prisma.order.update({
    where: { id: order.id },
    data: { filledQuantity: order.filledQuantity, status: order.status },
  });
}

/** Resting (open or partially filled limit) orders, used to rehydrate the in-memory book on boot. */
export async function findResting(stockId: string): Promise<Order[]> {
  const rows = await prisma.order.findMany({
    where: { stockId, type: "limit", status: { in: ["open", "partial"] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(toDomainOrder);
}
