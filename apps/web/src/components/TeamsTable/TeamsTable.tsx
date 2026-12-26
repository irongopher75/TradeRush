import { useId, useState } from "react";
import { SUSPEND_WORD, type AdminReinstatePayload, type AdminResult, type AdminSuspendPayload, type TeamRow } from "@trade-rush/shared";
import { Badge, Button, Card, placeholder, spokenLoading } from "@trade-rush/ui";
import { useFlash } from "../../hooks/useFlash";
import { formatMoney, formatRatio } from "../../lib/format";
import ledger from "../../styles/ledger.module.css";
import { TypedConfirm } from "../TypedConfirm/TypedConfirm";
import styles from "./TeamsTable.module.css";

export interface TeamsTableProps {
  /** Highest net value first, as the server sends them. Null until the first snapshot. */
  teams: TeamRow[] | null;
  /** False while offline: the figures shown are the last ones received. */
  live: boolean;
  /**
   * `useOrganizer().send`: one request, a fresh id, never resent. Without it the table is read-only and
   * shows no Suspend or Reinstate actions.
   */
  send?: {
    (event: "admin:suspend", payload: Omit<AdminSuspendPayload, "requestId">): Promise<AdminResult>;
    (event: "admin:reinstate", payload: Omit<AdminReinstatePayload, "requestId">): Promise<AdminResult>;
  };
}

/** What a row's action asks of the table: the team to act on, and the answer to show. */
interface Actions {
  /** The team whose Suspend is awaiting its typed word. */
  asking: string | null;
  calling: string | null;
  disabledReason?: string;
  ask: (entityId: string | null) => void;
  suspend: (team: TeamRow) => Promise<void>;
  reinstate: (team: TeamRow) => Promise<void>;
}

const FIGURES = ["Group", "Net value", "Cash", "Loan", "Margin ratio"];
const WAITING_ROWS = 5;

function Row({ team, actions }: { team: TeamRow; actions?: Actions }) {
  // A team moving to another rank is not a move in its value.
  const flash = useFlash(team.netValue, team.entityId);
  const reasonId = useId();
  const busy = Boolean(actions?.calling);
  return (
    <>
    <tr role="row" className={styles.row} data-call={team.inCall || undefined}>
      <th role="rowheader" scope="row">
        <span className={styles.team}>
          <span className={styles.rank} data-figure>
            {team.rank}
          </span>
          <span className={styles.name}>{team.name}</span>
          {team.inCall && <Badge tone="warn">Margin call</Badge>}
          {team.suspended && <Badge tone="warn">Suspended</Badge>}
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
      {actions && (
        <td role="cell" data-label="Action">
          <Button
            variant="secondary"
            aria-label={`${team.suspended ? "Reinstate" : "Suspend"} ${team.name}`}
            aria-disabled={Boolean(actions.disabledReason) || busy}
            aria-describedby={actions.disabledReason ? reasonId : undefined}
            pending={actions.calling === team.entityId}
            onClick={() => {
              if (actions.disabledReason || busy) return;
              if (team.suspended) void actions.reinstate(team);
              else actions.ask(actions.asking === team.entityId ? null : team.entityId);
            }}
          >
            {team.suspended ? "Reinstate" : "Suspend"}
          </Button>
          {actions.disabledReason && (
            <span id={reasonId} data-sr-only>
              {actions.disabledReason}
            </span>
          )}
        </td>
      )}
    </tr>
    {actions?.asking === team.entityId && !team.suspended && (
      <tr role="row" className={styles.confirmRow}>
        <td role="cell" colSpan={FIGURES.length + 2}>
          <div role="group" aria-label={`Confirm suspending ${team.name}`} className={styles.confirm}>
            <p>
              Suspend {team.name}? Its open orders are cancelled, it is logged out, and it cannot log in or trade until
              you reinstate it. Its cash, shares and history stay as they are.
            </p>
            <TypedConfirm
              word={SUSPEND_WORD}
              label="Suspend team"
              pending={actions.calling === team.entityId}
              disabledReason={actions.disabledReason}
              onConfirm={() => actions.suspend(team)}
            />
            <Button variant="secondary" autoFocus onClick={() => actions.ask(null)}>
              Keep team
            </Button>
          </div>
        </td>
      </tr>
    )}
    </>
  );
}

function Table({ teams, actions }: { teams: TeamRow[] | null; actions?: Actions }) {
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
          {["Team", ...FIGURES, ...(actions ? ["Action"] : [])].map((title) => (
            <th key={title} role="columnheader" scope="col" className={title === "Group" ? ledger.words : undefined}>
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {teams
          ? teams.map((team) => <Row key={team.entityId} team={team} actions={actions} />)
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

/** Every participant team by what it owns, live from the organizer's snapshot. */
export function TeamsTable({ teams, live, send }: TeamsTableProps) {
  const [asking, setAsking] = useState<string | null>(null);
  const [calling, setCalling] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(team: TeamRow, call: () => Promise<AdminResult>) {
    if (calling) return;
    setCalling(team.entityId);
    setAnswer(null);
    const result = await call();
    setCalling(null);
    setAsking(null);
    setAnswer(result.ok ? { ok: true, text: "done" in result ? result.done : "Done." } : { ok: false, text: result.error });
  }

  const actions: Actions | undefined = send && {
    asking: live ? asking : null,
    calling,
    disabledReason: live ? undefined : "You are offline. Teams can be suspended or reinstated once you reconnect.",
    ask: setAsking,
    suspend: (team) => run(team, () => send("admin:suspend", { teamName: team.name, word: SUSPEND_WORD })),
    reinstate: (team) => run(team, () => send("admin:reinstate", { teamName: team.name })),
  };
  return (
    <Card title="Teams">
      {!teams && spokenLoading}
      <div className={styles.body} data-live={live}>
        {!live && teams && (
          <p className={styles.stale}>Offline. These are the last figures received; they will update when you reconnect.</p>
        )}
        {teams?.some(({ group }) => group !== null) && (
          <p className={styles.note}>A team in a group is shown with its own share of the group's money.</p>
        )}
        <Table teams={teams} actions={actions} />
        {/* Always here, so what it comes to say is read out. */}
        <p role="status" className={styles.answer}>
          {answer?.ok ? answer.text : null}
        </p>
        {answer && !answer.ok && (
          <p role="alert" className={styles.error}>
            {answer.text}
          </p>
        )}
      </div>
    </Card>
  );
}
