import { prisma } from "../client.js";

export interface Team {
  entityId: string;
  name: string;
  teamCode: string;
}

/** Every participant team with a ledger: bots and organizers have no such login. */
export async function findTeams(): Promise<Team[]> {
  const users = await prisma.user.findMany({
    where: { role: "participant", entityId: { not: null } },
    select: { teamCode: true, entityId: true, entity: { select: { name: true } } },
  });
  return users.flatMap(({ teamCode, entityId, entity }) => (entityId && entity ? [{ entityId, name: entity.name, teamCode }] : []));
}
