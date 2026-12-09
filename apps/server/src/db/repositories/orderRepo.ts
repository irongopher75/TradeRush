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

/** Resting (open or partially filled limit) orders, used to rehydrate the in-memory book on boot. */
export async function findResting(stockId: string): Promise<Order[]> {
  const rows = await prisma.order.findMany({
    where: { stockId, type: "limit", status: { in: ["open", "partial"] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(toDomainOrder);
}
