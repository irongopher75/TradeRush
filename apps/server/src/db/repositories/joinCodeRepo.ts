import { prisma } from "../client.js";

export async function insert(codes: string[]): Promise<number> {
  const { count } = await prisma.joinCode.createMany({ data: codes.map((code) => ({ code })), skipDuplicates: true });
  return count;
}

/** True for a code that exists and has registered nobody. */
export async function isUnused(code: string): Promise<boolean> {
  return (await prisma.joinCode.count({ where: { code, userId: null } })) > 0;
}

export async function counts(): Promise<{ total: number; used: number }> {
  const [total, used] = await Promise.all([
    prisma.joinCode.count(),
    prisma.joinCode.count({ where: { userId: { not: null } } }),
  ]);
  return { total, used };
}
