import type { Prisma } from "@prisma/client";
import { prisma } from "../client.js";
import type { Entity } from "../../domain/entities/entity.js";

export function toDomainEntity(row: {
  id: string;
  cash: { toNumber(): number };
  debt: { toNumber(): number };
  positions: { stockId: string; quantity: number; averageCost: { toNumber(): number } }[];
}): Entity {
  const holdings: Record<string, number> = {};
  const averageCost: Record<string, number> = {};
  for (const position of row.positions) {
    holdings[position.stockId] = position.quantity;
    averageCost[position.stockId] = position.averageCost.toNumber();
  }
  return { id: row.id, cash: row.cash.toNumber(), debt: row.debt.toNumber(), holdings, averageCost };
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
  const position = {
    quantity: entity.holdings[stockId] ?? 0,
    averageCost: entity.averageCost[stockId] ?? 0,
  };
  return [
    prisma.entity.update({ where: { id: entity.id }, data: { cash: entity.cash, debt: entity.debt } }),
    prisma.position.upsert({
      where: { entityId_stockId: { entityId: entity.id, stockId } },
      create: { entityId: entity.id, stockId, ...position },
      update: position,
    }),
  ];
}
