import { ORGANIZER_STATE_MS, type BotRow, type FinalStandings, type HaltsSnapshot, type OrganizerState, type RoundState } from "@trade-rush/shared";
import type { PriceOf } from "../domain/bank/margin.js";
import type { Entity } from "../domain/entities/entity.js";
import { standings, type GroupInfo, type Participant } from "../domain/regulator/standings.js";

/**
 * What the organizer console shows: the market switches, the halts and one row per team. It reads
 * the facts through `deps` and pushes through `push` (the admin room, wired at boot), so it holds
 * no socket. Whatever changes something the console shows calls `markDirty`; a burst of those
 * becomes one push, and never more than one per `ORGANIZER_STATE_MS`. A quiet market pushes nothing
 * once everything is saved.
 */
export class OrganizerStateService {
  private timer: NodeJS.Timeout | undefined;
  private lastPush = 0;
  private stopped = false;

  constructor(
    private deps: {
      isOpen: () => boolean;
      onBreak: () => boolean;
      marginOn: () => boolean;
      botsOn: () => boolean;
      bots: () => BotRow[];
      registrationOpen: () => boolean;
      /** Writes accepted but not yet saved. */
      unsaved: () => number;
      round: () => RoundState;
      result: () => FinalStandings | null;
      halts: () => HaltsSnapshot;
      roster: () => { teams: Participant[]; groups: GroupInfo[] };
      /** By ledger id: a team's own, or its group's. */
      ledger: (ledgerId: string) => Entity | undefined;
      priceOf: PriceOf;
      /** By ledger id. */
      inCall: (ledgerId: string) => boolean;
      /** By a team's own ledger id. */
      suspended?: (ownId: string) => boolean;
      push: (state: OrganizerState) => void;
      now?: () => number;
    },
  ) {}

  snapshot(): OrganizerState {
    const { teams, groups } = this.deps.roster();
    const name = new Map(teams.map(({ id, name: teamName }) => [id, teamName]));
    return {
      tradingOpen: this.deps.isOpen(),
      onBreak: this.deps.onBreak(),
      marginOn: this.deps.marginOn(),
      botsOn: this.deps.botsOn(),
      bots: this.deps.bots(),
      registrationOpen: this.deps.registrationOpen(),
      unsaved: this.deps.unsaved(),
      round: this.deps.round(),
      result: this.deps.result(),
      halts: this.deps.halts(),
      teams: standings(teams, this.deps.ledger, this.deps.priceOf, groups, this.deps.inCall, this.deps.suspended),
      groups: groups.map(({ captain, members }) => ({
        captain: name.get(captain) ?? "A team",
        members: members.map(({ entityId }) => name.get(entityId) ?? "A team"),
      })),
    };
  }

  /** Something the console shows has changed: schedules one push, unless one is already scheduled. */
  markDirty(): void {
    if (this.timer || this.stopped) return;
    const wait = Math.max(0, this.lastPush + ORGANIZER_STATE_MS - (this.deps.now ?? Date.now)());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.lastPush = (this.deps.now ?? Date.now)();
      const state = this.snapshot();
      this.deps.push(state);
      // Saving changes nothing else the console shows, so a backlog is followed until it is gone.
      if (state.unsaved > 0) this.markDirty();
    }, wait);
  }

  /** Cancels a scheduled push (shutdown, tests). */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
