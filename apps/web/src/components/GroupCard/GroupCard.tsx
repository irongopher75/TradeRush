import { useId, useState, type FormEvent } from "react";
import { CLOSED_MESSAGE, captainDecidesMessage, type GroupState } from "@trade-rush/shared";
import { Badge, Button, Card, TextField, spokenLoading } from "@trade-rush/ui";
import { formatPercent } from "../../lib/format";
import type { GroupResult } from "../../lib/socketClient";
import styles from "./GroupCard.module.css";

export interface GroupCardProps {
  /** Null until the server has said. */
  group: GroupState | null;
  connected: boolean;
  /** A group call awaits the server's answer. */
  pending: boolean;
  /** Why the last call failed, or null. */
  error: string | null;
  /** Why merging is locked in this session, or undefined. */
  lockedReason?: string;
  /** The closing bell has rung: no new merging, but a group can still split. */
  closed?: boolean;
  onInvite: (teamName: string) => Promise<GroupResult>;
  onRespond: (inviteId: string, accept: boolean) => Promise<GroupResult>;
  onSplit: () => Promise<GroupResult>;
}

const OFFLINE = "You are offline. Groups are paused until you reconnect.";
const OFF_BREAK = "Merging and splitting open when the market is on a break.";
const NO_NAME = "Enter the name of a team or group.";

/** The one call in flight, so only its own button shows as busy. */
type Call = "invite" | "split" | `${"accept" | "decline"}:${string}`;

function Members({ group }: { group: GroupState }) {
  return (
    <>
      <ul className={styles.members} aria-label="Members of your group">
        {group.members.map(({ name, share }) => (
          <li key={name}>
            <span className={styles.name}>
              {name}
              {name === group.captain && <Badge tone="neutral">Captain</Badge>}
            </span>
            <span data-figure>{formatPercent(share)}</span>
          </li>
        ))}
      </ul>
      <p className={styles.note}>Each share is the net value that team brought into the group.</p>
    </>
  );
}

export function GroupCard({
  group,
  connected,
  pending,
  error,
  lockedReason,
  closed,
  onInvite,
  onRespond,
  onSplit,
}: GroupCardProps) {
  const [name, setName] = useState("");
  const [calling, setCalling] = useState<Call | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const reasonId = useId();
  const joinId = useId();
  const fieldId = useId();

  if (!group) {
    return (
      <Card title="Your group">
        {spokenLoading}
        <p className={styles.note} aria-hidden="true">
          Loading your group.
        </p>
      </Card>
    );
  }

  const answers = (
    <>
      {/* Always here, so what it comes to say is read out. */}
      <p role="status" className={styles.answer}>
        {done}
      </p>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </>
  );

  const grouped = group.members.length > 0;
  // Nothing held and nothing possible: say why, without a form that cannot be used.
  const unavailable = closed ? CLOSED_MESSAGE : lockedReason;
  if (unavailable && !grouped && group.invites.length === 0) {
    return (
      <Card title="Your group">
        <p className={styles.note}>{unavailable}</p>
        {answers}
      </Card>
    );
  }
  const typed = name.trim();
  // One line for why the buttons are held: the first thing in the way.
  const reason = !connected
    ? OFFLINE
    : !group.onBreak
      ? OFF_BREAK
      : !group.isCaptain
        ? captainDecidesMessage(group.captain)
        : undefined;
  // Joining has locks of its own, ahead of the break and the captaincy.
  const joinReason = !connected ? OFFLINE : closed ? CLOSED_MESSAGE : (lockedReason ?? reason);
  // One line when both say the same thing, so it is never printed twice.
  const heldId = reason === joinReason ? joinId : reasonId;
  // Closed again if the break ends, or the captaincy moves, with the question open.
  const asking = confirming && !reason;

  async function run(call: Call, send: () => Promise<GroupResult>) {
    if (pending) return;
    setCalling(call);
    setDone(null);
    const result = await send();
    setCalling(null);
    if (result.ok) setDone(result.done);
    return result;
  }

  async function invite(event: FormEvent) {
    event.preventDefault();
    if (joinReason || !typed) return;
    const result = await run("invite", () => onInvite(typed));
    if (result?.ok) setName("");
  }

  async function split() {
    await run("split", onSplit);
    setConfirming(false);
  }

  return (
    <Card title="Your group">
      <div className={styles.body}>
        {grouped ? (
          <Members group={group} />
        ) : (
          <p className={styles.note}>
            You are trading on your own, as {group.captain}. Invite another team or group to pool
            your money. Every member can then trade with it.
          </p>
        )}
        {group.invites.length > 0 && (
          <ul className={styles.invites} aria-label="Invitations">
            {group.invites.map(({ id, from, size }) => (
              <li key={id}>
                <p>
                  <strong>{from}</strong> invites you to a group of {size}.
                </p>
                <div className={styles.actions}>
                  <Button
                    variant="primary"
                    pending={calling === `accept:${id}`}
                    aria-disabled={Boolean(joinReason) || (pending && calling !== `accept:${id}`)}
                    aria-describedby={joinReason ? joinId : undefined}
                    onClick={() => !joinReason && void run(`accept:${id}`, () => onRespond(id, true))}
                  >
                    Accept
                  </Button>
                  <Button
                    variant="secondary"
                    pending={calling === `decline:${id}`}
                    aria-disabled={Boolean(reason) || (pending && calling !== `decline:${id}`)}
                    aria-describedby={reason ? heldId : undefined}
                    onClick={() => void run(`decline:${id}`, () => onRespond(id, false))}
                  >
                    Decline
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {asking ? (
          <div className={styles.confirm} role="group" aria-label="Confirm split">
            <p>
              Split your group? Cash, shares and loans are shared out in proportion to the net
              value each team brought in. The whole group dissolves, not just one team, and its open
              orders are cancelled.
            </p>
            <div className={styles.actions}>
              <Button variant="secondary" autoFocus onClick={() => setConfirming(false)}>
                Keep group
              </Button>
              <Button
                variant="primary"
                pending={calling === "split"}
                aria-disabled={pending && calling !== "split"}
                onClick={() => void split()}
              >
                Split group
              </Button>
            </div>
          </div>
        ) : (
          <>
            <form className={styles.form} onSubmit={invite} noValidate>
              <TextField
                id={fieldId}
                label="Invite a team or group"
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <Button
                type="submit"
                variant="secondary"
                pending={calling === "invite"}
                aria-disabled={Boolean(joinReason) || !typed || (pending && calling !== "invite")}
                aria-describedby={joinReason ? joinId : !typed ? `${reasonId}-name` : undefined}
              >
                Send invitation
              </Button>
              {!joinReason && !typed && (
                <p id={`${reasonId}-name`} className={styles.note}>
                  {NO_NAME}
                </p>
              )}
            </form>
            {grouped && (
              <Button
                variant="secondary"
                aria-disabled={Boolean(reason) || pending}
                aria-describedby={reason ? heldId : undefined}
                onClick={() => !reason && setConfirming(true)}
              >
                Split group
              </Button>
            )}
          </>
        )}
        {joinReason && (
          <p id={joinId} className={styles.note}>
            {joinReason}
          </p>
        )}
        {/* Decline and split are held for their own reason, when it differs. */}
        {reason && reason !== joinReason && (grouped || group.invites.length > 0) && (
          <p id={reasonId} className={styles.note}>
            {reason}
          </p>
        )}
        {answers}
      </div>
    </Card>
  );
}
