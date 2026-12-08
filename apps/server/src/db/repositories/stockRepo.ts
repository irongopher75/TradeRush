import { prisma } from "../client.js";

export async function findAllIds(): Promise<string[]> {
  const rows = await prisma.stock.findMany({ select: { id: true } });
  return rows.map((row) => row.id);
}
