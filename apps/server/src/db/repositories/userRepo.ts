import { Prisma } from "@prisma/client";
import { prisma } from "../client.js";
import { toDomainEntity } from "./entityRepo.js";
import type { Entity } from "../../domain/entities/entity.js";

export function findByTeamCode(teamCode: string) {
  return prisma.user.findUnique({
    where: { teamCode },
    include: { entity: { select: { name: true } } },
  });
}

/**
 * Creates the user, their entity and its positions in one nested write.
 * Returns null, with nothing written, if the team code is already taken.
 */
export async function createParticipant(params: {
  teamCode: string;
  pinHash: string;
  name: string;
  cash: number;
  positions: { stockId: string; quantity: number; averageCost: number }[];
}): Promise<Entity | null> {
  const { teamCode, pinHash, name, cash, positions } = params;
  try {
    const user = await prisma.user.create({
      data: {
        teamCode,
        pinHash,
        role: "participant",
        entity: { create: { name, cash, positions: { createMany: { data: positions } } } },
      },
      include: { entity: { include: { positions: true } } },
    });
    return toDomainEntity(user.entity!);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  }
}

/** False if there is no such team. */
export async function updatePinHash(teamCode: string, pinHash: string): Promise<boolean> {
  const { count } = await prisma.user.updateMany({ where: { teamCode }, data: { pinHash } });
  return count > 0;
}

/** False, with nothing written, if the team code is already taken. */
export async function createOrganizer(params: { teamCode: string; pinHash: string }): Promise<boolean> {
  try {
    await prisma.user.create({ data: { ...params, role: "admin" } });
    return true;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
    throw error;
  }
}
