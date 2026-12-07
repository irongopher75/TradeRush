import type { Prisma } from "@prisma/client";
import { prisma } from "../client.js";
import type { Entity } from "../../domain/entities/entity.js";

function toDomainEntity(row: {
  id: string;
  cash: { toNumber(): number };
  debt: { toNumber(): number };
  positions: { stockId: string; quantity: number }[];
}): Entity {
  const holdings: Record<string, number> = {};
  for (const position of row.positions) {
    holdings[position.stockId] = position.quantity;
  }
  return { id: row.id, cash: row.cash.toNumber(), debt: row.debt.toNumber(), holdings };
}

export async function create(id: string, name: string, startingCash: number): Promise<Entity> {
  const row = await prisma.entity.create({
    data: { id, name, cash: startingCash },
    include: { positions: true },
  });
  return toDomainEntity(row);
}

export async function loadAll(): Promise<Entity[]> {
  const rows = await prisma.entity.findMany({ include: { positions: true } });
  return rows.map(toDomainEntity);
}

/** Unexecuted writes for one entity's cash and its position in the traded stock. */
export function buildSave(entity: Entity, stockId: string): Prisma.PrismaPromise<unknown>[] {
  const quantity = entity.holdings[stockId] ?? 0;
  return [
    prisma.entity.update({ where: { id: entity.id }, data: { cash: entity.cash, debt: entity.debt } }),
    prisma.position.upsert({
      where: { entityId_stockId: { entityId: entity.id, stockId } },
      create: { entityId: entity.id, stockId, quantity },
      update: { quantity },
    }),
  ];
}
