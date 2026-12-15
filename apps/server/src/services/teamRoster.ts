import type { Team } from "../db/repositories/teamRepo.js";
import type { Participant } from "../domain/regulator/teamRows.js";

/** Every participant team known, for the organizer's table: loaded at boot, and added as teams register. */
export class TeamRoster {
  private names = new Map<string, string>();

  load(teams: Team[]): void {
    for (const { entityId, name } of teams) this.names.set(entityId, name);
  }

  teams(): Participant[] {
    return [...this.names].map(([id, name]) => ({ id, name }));
  }
}
