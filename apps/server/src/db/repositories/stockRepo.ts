import type { Company } from "@trade-rush/shared";
import { prisma } from "../client.js";

export async function findAllIds(): Promise<string[]> {
  const rows = await prisma.stock.findMany({ select: { id: true } });
  return rows.map((row) => row.id);
}

export async function findAll(): Promise<Company[]> {
  const rows = await prisma.stock.findMany({ orderBy: { symbol: "asc" } });
  return rows.map(({ id, symbol, name, sector, risk, profile, openingPrice }) => ({
    id,
    symbol,
    name,
    sector,
    risk,
    profile,
    openingPrice: openingPrice.toNumber(),
  }));
}

export async function anyExists(symbols: string[]): Promise<boolean> {
  return (await prisma.stock.count({ where: { symbol: { in: symbols } } })) > 0;
}

/** One statement, so the listing is all or nothing. */
export async function insert(companies: Omit<Company, "id">[]): Promise<void> {
  await prisma.stock.createMany({ data: companies });
}
