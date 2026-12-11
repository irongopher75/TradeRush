import { randomUUID } from "node:crypto";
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

/**
 * Creates entities with fixed ids and their positions in one transaction, skipping any row that is
 * already there, so a repeat (a restart, a second call) changes nothing. True only if the entities
 * were created now.
 */
export async function createFixed(
  entities: { id: string; name: string; cash: number; positions: { stockId: string; quantity: number; averageCost: number }[] }[],
): Promise<boolean> {
  const counts = await prisma.$transaction([
    ...entities.map(({ id, name, cash }) => prisma.$executeRaw`
      INSERT INTO "Entity" ("id", "name", "cash", "debt") VALUES (${id}, ${name}, ${cash}, 0)
      ON CONFLICT ("id") DO NOTHING`),
    ...entities.flatMap(({ id, positions }) =>
      positions.map(({ stockId, quantity, averageCost }) => prisma.$executeRaw`
        INSERT INTO "Position" ("id", "entityId", "stockId", "quantity", "averageCost")
        VALUES (${randomUUID()}, ${id}, ${stockId}, ${quantity}, ${averageCost})
        ON CONFLICT ("entityId", "stockId") DO NOTHING`),
    ),
  ]);
  // The first counts are the entities' inserts, 1 each when created now.
  return counts.slice(0, entities.length).every((count) => count === 1);
}

export async function loadAll(): Promise<Entity[]> {
  const rows = await prisma.entity.findMany({ include: { positions: true } });
  return rows.map(toDomainEntity);
}
