import { BREAK_MESSAGE, CLOSED_MESSAGE, PAUSED_MESSAGE, type RoundBroadcast } from "@trade-rush/shared";
import styles from "./BreakBanner.module.css";

export interface BreakBannerProps {
  onBreak: boolean;
  /** Undefined until the server has said. */
  phase?: RoundBroadcast["phase"];
  /** The round lets teams merge now, so a break is the time to do it. */
  mergersOpen: boolean;
}

/**
 * Shown for as long as the market is paused or on a break, and once it has closed for good; its
 * arrival is read out as it comes.
 */
export function BreakBanner({ onBreak, phase, mergersOpen }: BreakBannerProps) {
  const stopped = phase === "ended" ? CLOSED_MESSAGE : phase === "paused" ? PAUSED_MESSAGE : undefined;
  if (!stopped && !onBreak) return null;
  return (
    <p className={styles.banner} role="status">
      <strong>{stopped ?? BREAK_MESSAGE}</strong> No orders can be placed.
      {!stopped && mergersOpen && " Teams can merge into groups and groups can split now."}
    </p>
  );
}
