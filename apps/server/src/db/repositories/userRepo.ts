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

/** Rolls the registration back: another one used the code first. */
class CodeUsed extends Error {}

/**
 * Creates the user, their entity and its positions, and uses up the join code, all or nothing.
 * Returns why nothing was written if the team code is taken or the join code is not free.
 */
export async function createParticipant(params: {
  joinCode: string;
  teamCode: string;
  pinHash: string;
  name: string;
  cash: number;
  positions: { stockId: string; quantity: number; averageCost: number }[];
}): Promise<Entity | "name_taken" | "code_used"> {
  const { joinCode, teamCode, pinHash, name, cash, positions } = params;
  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          teamCode,
          pinHash,
          role: "participant",
          entity: { create: { name, cash, positions: { createMany: { data: positions } } } },
        },
        include: { entity: { include: { positions: true } } },
      });
      // Of two at once, the second waits here for the first and then finds the code taken.
      const { count } = await tx.joinCode.updateMany({ where: { code: joinCode, userId: null }, data: { userId: user.id } });
      if (count === 0) throw new CodeUsed();
      return toDomainEntity(user.entity!);
    });
  } catch (error) {
    if (error instanceof CodeUsed) return "code_used";
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "name_taken";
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
