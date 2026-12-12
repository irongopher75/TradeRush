import { BREAK_MESSAGE } from "@trade-rush/shared";
import styles from "./BreakBanner.module.css";

/** Shown for as long as the market is on a break; its arrival is read out as it comes. */
export function BreakBanner({ onBreak }: { onBreak: boolean }) {
  if (!onBreak) return null;
  return (
    <p className={styles.banner} role="status">
      <strong>{BREAK_MESSAGE}</strong> No orders can be placed. Teams can merge into groups and
      groups can split now.
    </p>
  );
}
