import { randomUUID } from "node:crypto";
import { BREAK_MESSAGE, captainDecidesMessage, CLOSED_MESSAGE, GROUP_MAX_MEMBERS, type FeedItem, type GroupState } from "@trade-rush/shared";
import type { GroupPayload, Team } from "../db/repositories/groupRepo.js";
import type { Write } from "../db/repositories/saveWrite.js";
import type { PriceOf } from "../domain/bank/margin.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import { splitLedger } from "../domain/entities/demerge.js";
import type { Entity } from "../domain/entities/entity.js";
import { mergeLedgers, mergeShares, netValue, type Share } from "../domain/entities/merge.js";
import type { GroupInfo, Participant } from "../domain/regulator/standings.js";
import { FeedRejected, isRecord, parseRequestId } from "../domain/market/news.js";
import { AuthError, parseName } from "./authService.js";
import type { EntityService } from "./entityService.js";
import type { FeedService } from "./feedService.js";
import type { OrderService } from "./orderService.js";
import type { RequestMemory } from "./requestMemory.js";
import type { RoundGates } from "./roundService.js";
import type { WriteQueue } from "./writeQueue.js";

/** What a merge, split, invitation or answer did. `affected`: own ledger ids of every team whose group state changed. */
export interface GroupOutcome {
  done: string;
  affected: string[];
  /** The feed announcement of a merge or split, to send to every screen. */
  item?: FeedItem;
}

interface Group {
  /** The captain's own ledger id. */
  captain: string;
  /** In joining order, the captain first. */
  members: Share[];
}

/** Between two captains, by own ledger id; the receiving side may be a group. */
interface Invite {
  id: string;
  from: string;
  to: string;
}

/**
 * Market breaks, and the groups that form during one. A break refuses every new order
 * (`assertTradable`, wired into `OrderRules`), whoever sends it: a team, a bot or a margin call.
 * Cancels, loans, repayments, interest and dividends do not go through that rule and keep working.
 * A break is not a halt: it never touches the halts, so a manual halt outlasts it. The switch is
 * saved as one "break" ledger event (latest wins at boot).
 *
 * A merge moves both sides' ledgers into a new group ledger; a split divides the group ledger among
 * its members by the value each brought. Logins keep their own ledger id: this service maps each
 * member to its group's ledger (`ledgerOf`). Each merge and split changes memory in one synchronous
 * step after cancelling the sides' open orders, then queues one write (a "merge" or "split" EventLog
 * row with the ledgers), which memory does not wait for. At boot `replay` rebuilds membership from
 * those rows. Invitations live in memory only and end with the break.
 */
export class GroupService {
  private breakOn = false;
  /** By group ledger id. */
  private groups = new Map<string, Group>();
  /** Own ledger id to group ledger id, for members of a group only. */
  private memberOf = new Map<string, string>();
  private invites = new Map<string, Invite>();
  /** By team code, as login looks them up. */
  private teams = new Map<string, Team>();
  private names = new Map<string, string>();
  /** Each row that is replayed at boot is stamped later than the one before, so replay keeps their order. */
  private lastPosted = 0;

  constructor(
    private deps: {
      feed: FeedService;
      writes: WriteQueue<Write>;
      requests: RequestMemory;
      isTradingOpen: () => boolean;
      entities: EntityService;
      orders: Pick<OrderService, "openOrders" | "cancel">;
      priceOf: PriceOf;
      /** By ledger id. */
      inCall: (ledgerId: string) => boolean;
      /** A team not loaded at boot (registered since), looked up by team code. */
      findTeam?: (teamCode: string) => Promise<Team | null>;
      now?: () => number;
      /** By own ledger id: a suspended team takes no part in a merge. Absent means none is. */
      isSuspended?: (ownId: string) => boolean;
      /** True once the round has ended: the market stays on a break for good. */
      isClosed?: () => boolean;
      /** The round's locks; absent means nothing is locked. */
      gates?: RoundGates;
    },
  ) {}

  get onBreak(): boolean {
    return this.breakOn;
  }

  /** Throws OrderRejected while the market is on a break. */
  assertTradable(): void {
    if (this.breakOn) throw new OrderRejected(BREAK_MESSAGE);
  }

  /**
   * The organizer's `{ requestId, on }`. Starting needs an open market and no break running; ending
   * needs a break, and forgets every invitation. Throws FeedRejected. A repeated request id returns
   * the first answer, not fresh, and does nothing. A fresh answer carries the feed item to send to
   * every screen.
   */
  setBreak(payload: unknown): { done: string; fresh: boolean; item?: FeedItem } {
    return this.deps.requests.once("break", payload, (requestId) => {
      const { on } = payload as Record<string, unknown>;
      if (typeof on !== "boolean") throw new FeedRejected("Say whether the market break starts or ends.");
      this.assertNotClosed(on);
      if (on && !this.deps.isTradingOpen()) throw new FeedRejected("A break needs an open market.");
      if (on === this.breakOn) throw new FeedRejected(on ? "The market is already on a break." : "The market is not on a break.");
      const item = this.commitBreak(on, requestId);
      return { done: on ? "The market is on a break." : "The break has ended.", item };
    });
  }

  /**
   * The round clock's switch, saved and announced exactly as the organizer's is (but with no request
   * to answer). Already in that state: nothing happens. Ending a break after the closing bell throws FeedRejected.
   * Returns the announcement to send to every screen, or nothing when the state did not change.
   */
  applyBreak(on: boolean): FeedItem | undefined {
    this.assertNotClosed(on);
    if (on !== this.breakOn) return this.commitBreak(on);
  }

  /** Whether the round lets teams merge now, the break aside. */
  private mergersOpen(): boolean {
    try {
      this.deps.gates?.check("mergers");
      return true;
    } catch {
      return false;
    }
  }

  private commitBreak(on: boolean, requestId?: string): FeedItem {
    this.breakOn = on;
    if (!on) this.invites.clear();
    const postedAt = this.now();
    const item = { id: randomUUID(), type: "break" as const, postedAt, details: { on } };
    this.deps.writes.push({ feed: { item, credits: [], ...(requestId === undefined ? {} : { answer: { requestId } }) } });
    return this.deps.feed.announce(
      on ? `The market is on a break. New orders are refused until it ends${this.mergersOpen() ? "; teams may merge" : ""}.` : "The break is over. Trading resumes.",
    );
  }

  private assertNotClosed(on: boolean): void {
    if (!on && this.deps.isClosed?.()) throw new FeedRejected(CLOSED_MESSAGE);
  }

  /** At boot: the payload of the latest break row; none means no break. */
  restoreBreak(latest: Record<string, unknown> | null): void {
    this.breakOn = latest?.on === true;
  }

  /** At boot, and for any team learnt since: who may be invited, and every team's name. */
  loadTeams(teams: Team[]): void {
    for (const team of teams) {
      this.teams.set(team.teamCode, team);
      this.names.set(team.entityId, team.name);
    }
  }

  /** At boot, before any socket is served: every merge and split row, oldest first. */
  replay(rows: { type: string; payload: unknown }[]): void {
    for (const { type, payload } of rows) {
      if (type === "restart") {
        this.restore((payload as { groups: GroupPayload[] }).groups);
        continue;
      }
      const { groupId, captain, members } = payload as GroupPayload;
      if (type === "split") {
        this.leave(groupId);
      } else if (type === "merge") {
        for (const { entityId } of members) {
          const old = this.memberOf.get(entityId);
          if (old) this.groups.delete(old);
        }
        this.join(groupId, { captain, members });
      }
    }
  }

  /** The ledger a team trades on: its group's, else its own. */
  /** Every group, as a restart keeps and puts them back. */
  snapshot(): GroupPayload[] {
    return [...this.groups].map(([groupId, { captain, members }]) => ({ groupId, captain, members }));
  }

  /** A restart: exactly these groups, and no invitation from the time undone. */
  restore(groups: GroupPayload[]): void {
    this.groups.clear();
    this.memberOf.clear();
    this.invites.clear();
    for (const { groupId, captain, members } of groups) this.join(groupId, { captain, members });
  }

  ledgerOf(ownId: string): string {
    return this.memberOf.get(ownId) ?? ownId;
  }

  /** 1 for a team's own ledger. */
  memberCount(ledgerId: string): number {
    return this.groups.get(ledgerId)?.members.length ?? 1;
  }

  /** For the organizer: every participant team known, and every merged group with its members' shares. */
  roster(): { teams: Participant[]; groups: GroupInfo[] } {
    return {
      teams: [...this.names].map(([id, name]) => ({ id, name })),
      groups: [...this.groups].map(([ledger, { captain, members }]) => ({
        ledger,
        name: this.groupName(captain),
        captain,
        members,
      })),
    };
  }

  state(ownId: string): GroupState {
    const ledger = this.ledgerOf(ownId);
    const captain = this.captainOf(ledger);
    return {
      onBreak: this.breakOn,
      captain: this.nameOf(captain),
      isCaptain: captain === ownId,
      members: this.groups.get(ledger)?.members.map(({ entityId, share }) => ({ name: this.nameOf(entityId), share })) ?? [],
      // Every member sees them; only the captain may answer.
      invites: [...this.invites.values()]
        .filter((invite) => invite.to === captain)
        .map(({ id, from }) => ({ id, from: this.nameOf(from), size: this.memberCount(this.ledgerOf(from)) + this.memberCount(ledger) })),
    };
  }

  /**
   * A captain invites a team, or the group it is in, by name; that side's captain is asked. Throws
   * OrderRejected. Affects the invited side.
   */
  async invite(ownId: string, teamName: unknown): Promise<GroupOutcome> {
    this.assertInvitationsOpen();
    this.deps.gates?.check("mergers");
    this.assertBreak("merge");
    const team = await this.findTeam(teamName);
    // Checked after the lookup, as the bell, the break or the groups may have changed meanwhile.
    this.assertInvitationsOpen();
    this.assertBreak("merge");
    this.assertCaptain(ownId);
    if (!team) throw new OrderRejected(`There is no team called “${typeof teamName === "string" ? teamName.trim() : ""}”.`);
    const from = this.ledgerOf(ownId);
    const to = this.ledgerOf(team.entityId);
    if (from === to) throw new OrderRejected(`${team.name} is already in your group.`);
    const captain = this.captainOf(to);
    if ([...this.invites.values()].some((invite) => invite.from === ownId && invite.to === captain)) {
      throw new OrderRejected(`You have already invited ${team.name}.`);
    }
    this.assertCanMerge(from, to);
    const id = randomUUID();
    this.invites.set(id, { id, from: ownId, to: captain });
    return { done: `You invited ${team.name}.`, affected: this.membersOf(to) };
  }

  /**
   * The invited captain's answer. Accepting checks everything again, then merges at once. Throws
   * OrderRejected. Declining affects the invited side; a merge, both.
   */
  respond(ownId: string, inviteId: unknown, accept: unknown): GroupOutcome {
    if (accept === true) {
      this.assertInvitationsOpen();
      this.deps.gates?.check("mergers");
    }
    this.assertBreak("merge");
    this.assertCaptain(ownId);
    const invite = typeof inviteId === "string" ? this.invites.get(inviteId) : undefined;
    if (!invite || invite.to !== ownId) throw new OrderRejected("This invitation is no longer open.");
    if (typeof accept !== "boolean") throw new OrderRejected("Say whether you accept the invitation.");
    const to = this.ledgerOf(ownId);
    if (!accept) {
      this.invites.delete(invite.id);
      return { done: `You declined ${this.nameOf(invite.from)}'s invitation.`, affected: this.membersOf(to) };
    }
    const from = this.ledgerOf(invite.from);
    this.assertCanMerge(from, to);
    return this.merge(invite.from, from, to);
  }

  /** The captain dissolves the group. Throws OrderRejected. A repeated request id returns the first answer, not fresh. */
  split(ownId: string, requestId: unknown): GroupOutcome & { fresh: boolean } {
    const payload = { requestId };
    try {
      parseRequestId(payload);
    } catch (error) {
      // A team's refusal, worded as the organizer's would be.
      if (error instanceof FeedRejected) throw new OrderRejected(error.message);
      throw error;
    }
    return this.deps.requests.once(`split:${encodeURIComponent(ownId)}`, payload, () => {
      this.assertBreak("split");
      const ledger = this.ledgerOf(ownId);
      if (!this.groups.has(ledger)) throw new OrderRejected("Your team is not in a group.");
      this.assertCaptain(ownId);
      return this.dissolve(ledger);
    });
  }

  /**
   * The organizer's `{ requestId, teamName }`: dissolves the group that team is in, for a captain who
   * is missing or unwilling. Throws FeedRejected. A repeated request id returns the first answer.
   */
  async splitByName(payload: unknown): Promise<GroupOutcome & { fresh: boolean }> {
    parseRequestId(payload);
    const teamName = isRecord(payload) ? payload.teamName : undefined;
    const team = await this.findTeam(teamName);
    try {
      return this.deps.requests.once("split", payload, () => {
        this.assertBreak("split");
        if (!team) throw new FeedRejected(`There is no team called “${typeof teamName === "string" ? teamName.trim() : ""}”.`);
        const ledger = this.ledgerOf(team.entityId);
        if (!this.groups.has(ledger)) throw new FeedRejected(`${team.name} is not in a group.`);
        return this.dissolve(ledger);
      });
    } catch (error) {
      if (error instanceof OrderRejected) throw new FeedRejected(error.message);
      throw error;
    }
  }

  private merge(captain: string, from: string, to: string): GroupOutcome {
    const sharesOf = (ledger: string) => this.groups.get(ledger)?.members ?? [{ entityId: ledger, share: 1 }];
    // First, so their cancels are saved before the ledgers move.
    this.cancelOrders(from);
    this.cancelOrders(to);
    const a = this.deps.entities.get(from);
    const b = this.deps.entities.get(to);
    const groupId = randomUUID();
    const members = mergeShares(sharesOf(from), netValue(a, this.deps.priceOf), sharesOf(to), netValue(b, this.deps.priceOf));
    const group = mergeLedgers(groupId, a, b);
    const emptied = [a, b].map(empty);
    this.deps.entities.commit([group, ...emptied]);
    this.groups.delete(from);
    this.groups.delete(to);
    this.join(groupId, { captain, members });
    this.prune();
    this.save("merge", group, emptied, { groupId, captain, members });
    const names = listNames(members.map(({ entityId }) => this.nameOf(entityId)));
    const item = this.deps.feed.announce(`${names} have merged into one group, led by ${this.nameOf(captain)}.`);
    return { done: `${names} are now one group.`, affected: members.map(({ entityId }) => entityId), item };
  }

  /** Each member's own ledger receives its part of the group ledger, which is left empty. */
  private dissolve(ledger: string): GroupOutcome {
    const { captain, members } = this.groups.get(ledger)!;
    this.cancelOrders(ledger);
    const pooled = this.deps.entities.get(ledger);
    const parts = splitLedger(pooled, members).map((part) => mergeLedgers(part.id, this.deps.entities.get(part.id), part));
    const emptied = empty(pooled);
    this.deps.entities.commit([emptied, ...parts]);
    this.leave(ledger);
    this.prune();
    this.save("split", emptied, parts, { groupId: ledger, captain, members });
    const names = listNames(members.map(({ entityId }) => this.nameOf(entityId)));
    const item = this.deps.feed.announce(`The group led by ${this.nameOf(captain)} has split: ${names} trade on their own again.`);
    return { done: "The group has split.", affected: members.map(({ entityId }) => entityId), item };
  }

  private save(type: "merge" | "split", group: Entity, ledgers: Entity[], payload: GroupPayload): void {
    const postedAt = this.stamp();
    const name = this.groupName(payload.captain);
    this.deps.writes.push({ group: { id: randomUUID(), type, postedAt, name, group, ledgers, payload } });
  }

  /** The time for the next replayed row: now, and never the same millisecond as the row before. */
  stamp(): number {
    this.lastPosted = Math.max(this.now(), this.lastPosted + 1);
    return this.lastPosted;
  }

  private cancelOrders(ledger: string): void {
    for (const { stockId, id } of this.deps.orders.openOrders(ledger)) this.deps.orders.cancel(stockId, id, ledger);
  }

  private join(groupId: string, group: Group): void {
    this.groups.set(groupId, group);
    for (const { entityId } of group.members) this.memberOf.set(entityId, groupId);
  }

  private leave(groupId: string): void {
    for (const { entityId } of this.groups.get(groupId)?.members ?? []) this.memberOf.delete(entityId);
    this.groups.delete(groupId);
  }

  /** Invitations whose sender or receiver is no longer a captain, or that are now inside one group, are gone. */
  private prune(): void {
    for (const invite of this.invites.values()) {
      if (!this.isCaptain(invite.from) || !this.isCaptain(invite.to) || this.ledgerOf(invite.from) === this.ledgerOf(invite.to)) {
        this.invites.delete(invite.id);
      }
    }
  }

  /** Size, then each side: not suspended, not in a margin call, worth more than nothing. */
  private assertCanMerge(from: string, to: string): void {
    // A suspended team is never in a group (it is refused while in one), so its ledger id is its own.
    for (const ledger of [from, to]) {
      if (this.deps.isSuspended?.(ledger)) {
        throw new OrderRejected(`${this.nameOf(ledger)} is suspended and cannot join a group.`);
      }
    }
    const size = this.memberCount(from) + this.memberCount(to);
    if (size > GROUP_MAX_MEMBERS) {
      throw new OrderRejected(`A group can have at most ${GROUP_MAX_MEMBERS} members; this would make ${size}.`);
    }
    for (const ledger of [from, to]) {
      const captain = this.nameOf(this.captainOf(ledger));
      const who = this.groups.has(ledger) ? `${captain}'s group` : captain;
      if (this.deps.inCall(ledger)) throw new OrderRejected(`${who} is in a margin call and cannot merge until it ends.`);
      if (!(netValue(this.deps.entities.get(ledger), this.deps.priceOf) > 0)) {
        throw new OrderRejected(`${who} is worth nothing or less and cannot merge.`);
      }
    }
  }

  /** The closing bell leaves a break that never ends, so it must not open a new round of mergers. */
  private assertInvitationsOpen(): void {
    if (this.deps.isClosed?.()) throw new OrderRejected(CLOSED_MESSAGE);
  }

  private assertBreak(action: "merge" | "split"): void {
    if (!this.breakOn) throw new OrderRejected(`Teams can ${action} only during a market break.`);
  }

  /** Every member trades, borrows and repays; only the captain changes who is in the group. */
  private assertCaptain(ownId: string): void {
    if (!this.isCaptain(ownId)) throw new OrderRejected(captainDecidesMessage(this.nameOf(this.captainOf(this.ledgerOf(ownId)))));
  }

  /** A team on its own is its own captain. */
  private isCaptain(ownId: string): boolean {
    return this.captainOf(this.ledgerOf(ownId)) === ownId;
  }

  private captainOf(ledgerId: string): string {
    return this.groups.get(ledgerId)?.captain ?? ledgerId;
  }

  private membersOf(ledgerId: string): string[] {
    return this.groups.get(ledgerId)?.members.map(({ entityId }) => entityId) ?? [ledgerId];
  }

  private groupName(captain: string): string {
    return `Group of ${this.nameOf(captain)}`;
  }

  nameOf(entityId: string): string {
    return this.names.get(entityId) ?? "A team";
  }

  /** Looked up by team code, as login does: memory first, then the database for a team registered since boot. */
  private async findTeam(teamName: unknown): Promise<Team | null> {
    let teamCode: string;
    try {
      teamCode = parseName(teamName).teamCode;
    } catch (error) {
      if (error instanceof AuthError) return null;
      throw error;
    }
    const known = this.teams.get(teamCode);
    if (known) return known;
    const found = (await this.deps.findTeam?.(teamCode)) ?? null;
    if (found) this.loadTeams([found]);
    return found;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

/** Cash, debt and every holding at zero; the rows stay. */
function empty(entity: Entity): Entity {
  const zeros = Object.fromEntries(Object.keys(entity.holdings).map((stockId) => [stockId, 0]));
  return { ...entity, cash: 0, debt: 0, holdings: zeros, averageCost: { ...zeros } };
}

/** "A", "A and B", "A, B and C". */
function listNames(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
