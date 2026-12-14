import { CLOSED_MESSAGE } from "@trade-rush/shared";
import { Badge } from "@trade-rush/ui";
import { useNow } from "../../hooks/useNow";
import { formatCountdown } from "../../lib/format";
import type { ParticipantRound } from "../../store/participantRoundStore";
import styles from "./RoundCountdown.module.css";

/** Often enough that the second shown is never visibly behind. */
const TICK_MS = 250;

/**
 * The round's current step and the time left in it, counted from when the server last spoke, so late
 * ticks never add up. Empty before the round, but always in place so that nothing moves when it starts.
 */
export function RoundCountdown({ round }: { round: ParticipantRound | null }) {
  const running = round?.phase === "running";
  const now = useNow(running, TICK_MS);
  const shown = round && round.phase !== "waiting" ? round : null;
  const ended = shown?.phase === "ended";
  // A tick older than the message counts as no time passed.
  const left = shown && shown.remainingMs - (running ? Math.max(0, now - shown.receivedAt) : 0);

  return (
    <div>
      <div className={styles.countdown}>
        {/* Read out when the step, not the second, changes. */}
        <p aria-live="polite" className={styles.label}>
          {ended ? CLOSED_MESSAGE : shown?.label}
          {shown?.phase === "paused" && <Badge tone="warn">Paused</Badge>}
        </p>
        {shown && !ended && (
          <p className={styles.time}>
            <span data-figure>{formatCountdown(left!)}</span> left
          </p>
        )}
      </div>
    </div>
  );
}
