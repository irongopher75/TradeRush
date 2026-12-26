import type { TeamRow } from "@trade-rush/shared";
import { marginRatio, type PriceOf } from "../bank/margin.js";
import { roundMoney, type Entity } from "../entities/entity.js";
import { netValue, type Share } from "../entities/merge.js";

export interface Participant {
  id: string;
  name: string;
}

/** A merged group: its ledger id, its display name, and its members' shares by their own ledger ids (the captain among them). */
export interface GroupInfo {
  ledger: string;
  name: string;
  captain: string;
  members: Share[];
}

/**
 * Who is winning: one row per participant, highest net value first. Equal values share a rank and go
 * by name. A group member owns its share of the group's ledger, so its money is that share of the
 * group's and joining a group lifts nobody; the margin ratio is the group's own, as the group is
 * called as one. Bots and group ledgers are not participants, so they never appear.
 */
export function standings(
  participants: Participant[],
  ledgerOf: (ledgerId: string) => Entity | undefined,
  priceOf: PriceOf,
  groups: GroupInfo[],
  inCall: (ledgerId: string) => boolean,
  isSuspended: (ownId: string) => boolean = () => false,
): TeamRow[] {
  const placeOf = new Map(groups.flatMap((group) => group.members.map(({ entityId, share }) => [entityId, { group, share }] as const)));
  const rows: TeamRow[] = [];
  for (const { id, name } of participants) {
    const { group, share } = placeOf.get(id) ?? { group: undefined, share: 1 };
    const entity = ledgerOf(group?.ledger ?? id);
    if (!entity) continue;
    const value = netValue(entity, priceOf);
    rows.push({
      rank: 0,
      entityId: id,
      name,
      netValue: roundMoney(value * share),
      cash: roundMoney(entity.cash * share),
      debt: roundMoney(entity.debt * share),
      ratio: marginRatio(entity, priceOf),
      inCall: inCall(entity.id),
      group: group?.name ?? null,
      groupValue: group ? value : null,
      captain: group?.captain === id,
      suspended: isSuspended(id),
    });
  }
  rows.sort((a, b) => b.netValue - a.netValue || a.name.localeCompare(b.name));
  rows.forEach((row, index) => {
    const above = rows[index - 1];
    row.rank = above?.netValue === row.netValue ? above.rank : index + 1;
  });
  return rows;
}
