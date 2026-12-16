import { useId, useState } from "react";
import type { AdminResult, AdminSplitPayload, OrganizerState } from "@trade-rush/shared";
import { Badge, Button, Card, spokenLoading } from "@trade-rush/ui";
import styles from "./GroupRows.module.css";

export interface GroupRowsProps {
  /** Null until the first snapshot. */
  groups: OrganizerState["groups"] | null;
  onBreak: boolean;
  connected: boolean;
  /** `useOrganizer().send`: one request, a fresh id, never resent. */
  send: (event: "admin:split", payload: Omit<AdminSplitPayload, "requestId">) => Promise<AdminResult>;
}

const OFFLINE = "You are offline. Groups can be split once you reconnect.";
const OFF_BREAK = "A group can be split only during a break. Start one under Market.";
const names = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** Every merged group, and the terminal's team:split for a captain who is missing or unwilling. */
export function GroupRows({ groups, onBreak, connected, send }: GroupRowsProps) {
  // A group is named by its captain, who is in no other group.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [calling, setCalling] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ ok: boolean; text: string } | null>(null);
  const reasonId = useId();

  if (!groups) {
    return (
      <Card title="Groups">
        {spokenLoading}
        <p className={styles.note} aria-hidden="true">
          Loading the groups.
        </p>
      </Card>
    );
  }

  // The first thing in the way. An open question closes if the break ends or the link drops.
  const reason = !connected ? OFFLINE : !onBreak ? OFF_BREAK : undefined;
  const asking = reason ? null : confirming;

  async function split(captain: string) {
    if (reason || calling) return;
    setCalling(captain);
    setAnswer(null);
    const result = await send("admin:split", { teamName: captain });
    setCalling(null);
    setConfirming(null);
    setAnswer(result.ok ? { ok: true, text: "done" in result ? result.done : "The group was split." } : { ok: false, text: result.error });
  }

  return (
    <Card title="Groups">
      <div className={styles.body}>
        {groups.length === 0 ? (
          <p className={styles.note}>No groups yet. Teams can merge with each other during a break.</p>
        ) : (
          <ul className={styles.groups}>
            {groups.map(({ captain, members }) => (
              <li key={captain} aria-label={`Group led by ${captain}`} className={styles.group}>
                <div className={styles.head}>
                  <ul className={styles.members}>
                    {members.map((member) => (
                      <li key={member} className={styles.member}>
                        {member}
                        {member === captain && <Badge tone="neutral">Captain</Badge>}
                      </li>
                    ))}
                  </ul>
                  {asking !== captain && (
                    <Button
                      variant="secondary"
                      aria-disabled={Boolean(reason) || Boolean(calling)}
                      aria-describedby={reason ? reasonId : undefined}
                      onClick={() => !reason && !calling && setConfirming(captain)}
                    >
                      Split
                    </Button>
                  )}
                </div>
                {asking === captain && (
                  <div className={styles.confirm} role="group" aria-label="Confirm split">
                    <p>
                      Split {names.format(members)}? Their open orders are cancelled and each team gets back its share of
                      the group&rsquo;s cash, shares and loan.
                    </p>
                    <div className={styles.actions}>
                      <Button variant="secondary" autoFocus aria-disabled={calling === captain} onClick={() => !calling && setConfirming(null)}>
                        Keep group
                      </Button>
                      <Button variant="primary" pending={calling === captain} onClick={() => void split(captain)}>
                        Split group
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {reason && groups.length > 0 && (
          <p id={reasonId} className={styles.note}>
            {reason}
          </p>
        )}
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
