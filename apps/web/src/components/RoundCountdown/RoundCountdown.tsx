import { CLOSED_MESSAGE } from "@trade-rush/shared";
import { Badge } from "@trade-rush/ui";
import { useRound } from "../../hooks/useRound";
import { formatCountdown } from "../../lib/format";
import styles from "./RoundCountdown.module.css";

/**
 * The round's current step and the time left in it, ticked down from when the server last spoke.
 * Empty before the round, but always in place so that nothing moves when it starts.
 */
export function RoundCountdown() {
  const { round, timeLeftMs } = useRound();
  const shown = round && round.phase !== "waiting" ? round : null;
  const ended = shown?.phase === "ended";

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
            <span data-figure>{formatCountdown(timeLeftMs)}</span> left
          </p>
        )}
      </div>
    </div>
  );
}
