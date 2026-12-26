import type { ReactNode } from "react";
import { STARTING_VALUE } from "@trade-rush/shared";
import { Badge, Button, placeholder, spokenLoading } from "@trade-rush/ui";
import { useCountUp } from "../../hooks/useCountUp";
import { changeFrom, toPaise, trendOf } from "../../lib/calc";
import { formatMoney, formatPercent, formatSignedMoney, formatSignedPercent } from "../../lib/format";
import styles from "./PortfolioHeader.module.css";

export interface PortfolioHeaderProps {
  teamName: string;
  /** What the team owns: in a group, its share of the group's. Null until it can be worked out, as is `cashFree`. */
  value: number | null;
  /** In a group: the team's fraction of it, and the whole group's value. */
  group?: { share: number; value: number | null };
  cashFree: number | null;
  connected: boolean;
  onLogout: () => void;
  /** The round countdown, set after the figures. */
  round?: ReactNode;
}

export function PortfolioHeader({
  teamName,
  value,
  group,
  cashFree,
  connected,
  onLogout,
  round,
}: PortfolioHeaderProps) {
  const shown = useCountUp(value);
  // The change is taken from the real value, so it never reads an in-between figure.
  const change = value === null ? null : toPaise(value - STARTING_VALUE);

  return (
    <header className={styles.header}>
      <div className={styles.top}>
        <h1 className={styles.name}>{teamName}</h1>
        <Badge tone={connected ? "neutral" : "warn"}>{connected ? "Live" : "Reconnecting"}</Badge>
      </div>
      <div className={styles.logout}>
        <Button variant="secondary" onClick={onLogout}>
          Log out
        </Button>
      </div>
      <div className={styles.figures} data-live={connected}>
        {(value === null || cashFree === null) && spokenLoading}
        <div>
          <p className={styles.label}>
            {group ? "Your share of the group" : "Portfolio value"}
            {!connected && value !== null && <Badge tone="warn">Not live</Badge>}
          </p>
          <p className={styles.value}>
            {shown === null ? placeholder : <span data-figure>{formatMoney(shown)}</span>}
          </p>
          <p className={styles.change}>
            {change === null ? (
              placeholder
            ) : (
              <>
                <span data-trend={trendOf(change)}>
                  {formatSignedMoney(change)} (
                  {formatSignedPercent(changeFrom(value!, STARTING_VALUE))})
                </span>{" "}
                from {formatMoney(STARTING_VALUE)}
              </>
            )}
          </p>
          {group && (
            <p className={`${styles.change} ${styles.whole}`}>
              {formatPercent(group.share)} of the group's {group.value === null ? placeholder : formatMoney(group.value)}
            </p>
          )}
        </div>
        <div className={styles.cash}>
          <p className={styles.label}>{group ? "Group's cash free" : "Cash free"}</p>
          <p className={styles.cashValue}>
            {cashFree === null ? placeholder : <span data-figure>{formatMoney(cashFree)}</span>}
          </p>
        </div>
        {round}
      </div>
    </header>
  );
}
