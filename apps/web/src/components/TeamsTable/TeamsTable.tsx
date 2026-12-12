import type { TeamRow } from "@trade-rush/shared";
import { Badge, Card, placeholder, spokenLoading } from "@trade-rush/ui";
import { useFlash } from "../../hooks/useFlash";
import { formatMoney, formatRatio } from "../../lib/format";
import ledger from "../../styles/ledger.module.css";
import styles from "./TeamsTable.module.css";

export interface TeamsTableProps {
  /** Highest net value first, as the server sends them. Null until the first snapshot. */
  teams: TeamRow[] | null;
  /** False while offline: the figures shown are the last ones received. */
  live: boolean;
}

const FIGURES = ["Group", "Net value", "Cash", "Loan", "Margin ratio"];
const WAITING_ROWS = 5;

function Row({ team, rank }: { team: TeamRow; rank: number }) {
  // A team moving to another rank is not a move in its value.
  const flash = useFlash(team.netValue, team.entityId);
  return (
    <tr role="row" className={styles.row} data-call={team.inCall || undefined}>
      <th role="rowheader" scope="row">
        <span className={styles.team}>
          <span className={styles.rank} data-figure>
            {rank}
          </span>
          <span className={styles.name}>{team.name}</span>
          {team.inCall && <Badge tone="warn">Margin call</Badge>}
        </span>
      </th>
      <td role="cell" data-label="Group" className={ledger.words}>
        {team.group ? (
          <span className={styles.group}>
            <span>{team.group}</span>
            {team.captain && <Badge tone="neutral">Captain</Badge>}
          </span>
        ) : (
          <span className={styles.none}>On its own</span>
        )}
      </td>
      <td role="cell" data-label="Net value">
        <span key={flash.count} data-figure data-flash={flash.direction}>
          {formatMoney(team.netValue)}
        </span>
      </td>
      <td role="cell" data-label="Cash">
        <span data-figure>{formatMoney(team.cash)}</span>
      </td>
      <td role="cell" data-label="Loan">
        <span data-figure>{formatMoney(team.debt)}</span>
      </td>
      <td role="cell" data-label="Margin ratio">
        {team.ratio === null ? (
          <span className={styles.none}>No loan</span>
        ) : (
          <span data-figure>{formatRatio(team.ratio)}</span>
        )}
      </td>
    </tr>
  );
}

function Table({ teams }: { teams: TeamRow[] | null }) {
  if (teams?.length === 0) {
    return (
      <p className={ledger.empty}>
        No team has registered yet. Teams appear here as they sign up, highest net value first.
      </p>
    );
  }
  return (
    <table role="table" aria-label="Teams" aria-busy={!teams} className={`${ledger.table} ${styles.table}`}>
      <thead role="rowgroup">
        <tr role="row">
          {["Team", ...FIGURES].map((title) => (
            <th key={title} role="columnheader" scope="col" className={title === "Group" ? ledger.words : undefined}>
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {teams
          ? teams.map((team, index) => <Row key={team.entityId} team={team} rank={index + 1} />)
          : Array.from({ length: WAITING_ROWS }, (_, index) => (
              <tr key={index} role="row">
                <th role="rowheader" scope="row">
                  {placeholder}
                </th>
                {FIGURES.map((title) => (
                  <td key={title} role="cell" data-label={title}>
                    {placeholder}
                  </td>
                ))}
              </tr>
            ))}
      </tbody>
    </table>
  );
}

/** Every participant team, live from the organizer's snapshot. */
export function TeamsTable({ teams, live }: TeamsTableProps) {
  return (
    <Card title="Teams">
      {!teams && spokenLoading}
      <div className={styles.body} data-live={live}>
        {!live && teams && (
          <p className={styles.stale}>Offline. These are the last figures received; they will update when you reconnect.</p>
        )}
        <Table teams={teams} />
      </div>
    </Card>
  );
}
