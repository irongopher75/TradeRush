import type { TeamRow } from "@trade-rush/shared";
import { marginRatio, type PriceOf } from "../bank/margin.js";
import type { Entity } from "../entities/entity.js";
import { netValue } from "../entities/merge.js";

export interface Participant {
  id: string;
  name: string;
}

/** A merged group: its ledger id, its display name, and its members' own ledger ids (the captain among them). */
export interface GroupInfo {
  ledger: string;
  name: string;
  captain: string;
  members: string[];
}

/**
 * One row per participant. A group member shows the figures of the group ledger it trades on, with
 * the group's name and whether it leads; its own emptied ledger is never read. Bots and group
 * ledgers are not participants, so they never appear. Highest net value first, ties by name.
 */
export function teamRows(
  participants: Participant[],
  ledgerOf: (ledgerId: string) => Entity | undefined,
  priceOf: PriceOf,
  groups: GroupInfo[],
  inCall: (ledgerId: string) => boolean,
  isSuspended: (ownId: string) => boolean = () => false,
): TeamRow[] {
  const groupOf = new Map(groups.flatMap((group) => group.members.map((id) => [id, group] as const)));
  const rows: TeamRow[] = [];
  for (const { id, name } of participants) {
    const group = groupOf.get(id);
    const entity = ledgerOf(group?.ledger ?? id);
    if (!entity) continue;
    rows.push({
      entityId: id,
      name,
      netValue: netValue(entity, priceOf),
      cash: entity.cash,
      debt: entity.debt,
      ratio: marginRatio(entity, priceOf),
      inCall: inCall(entity.id),
      group: group?.name ?? null,
      captain: group?.captain === id,
      suspended: isSuspended(id),
    });
  }
  return rows.sort((a, b) => b.netValue - a.netValue || a.name.localeCompare(b.name));
}
