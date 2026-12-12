import { useEffect, useMemo, useRef, useState } from "react";
import type { Company, Halt, Trade } from "@trade-rush/shared";
import { Badge, Button, Card, spokenLoading } from "@trade-rush/ui";
import { toCandles } from "../../lib/candles";
import { formatMoney } from "../../lib/format";
import { drawChart, LONG_PERIOD, SHORT_PERIOD, type DrawnChart } from "./drawChart";
import styles from "./PriceChart.module.css";

export interface PriceChartProps {
  company: Company;
  /** The company's trades, oldest first; undefined until they arrive. */
  trades: Trade[] | undefined;
  live: boolean;
  /** Null while it trades. */
  halt: Halt | null;
}

/** A key entry for an average, with what it still waits for while there are too few candles. */
function Average({ period, have, line }: { period: number; have: number; line: string }) {
  return (
    <li className={styles.entry}>
      <span className={`${styles.swatch} ${line}`} aria-hidden="true" />
      <span>
        {period}-minute average
        {have < period && <span className={styles.waiting}>Appears after {period} minutes of trading.</span>}
      </span>
    </li>
  );
}

/**
 * The selected company's price, one candle a minute, drawn from the trades the store already
 * holds. Averages and volume are a view of those same candles, shown or hidden on this screen only.
 */
export function PriceChart({ company, trades, live, halt }: PriceChartProps) {
  const [indicators, setIndicators] = useState(false);
  const candles = useMemo(() => toCandles(trades ?? []), [trades]);
  const plot = useRef<HTMLDivElement>(null);
  const chart = useRef<DrawnChart | null>(null);

  useEffect(() => {
    const drawn = drawChart(plot.current!);
    chart.current = drawn;
    return () => {
      drawn.remove();
      chart.current = null;
    };
  }, []);
  useEffect(() => chart.current!.show(candles), [candles]);
  useEffect(() => chart.current!.setIndicators(indicators), [indicators]);
  useEffect(() => chart.current!.setLive(live), [live]);

  const latest = candles.at(-1);
  const description = latest
    ? `Price of ${company.name}, one candle a minute: ${candles.length} ${candles.length === 1 ? "candle" : "candles"}, the latest closing at ${formatMoney(latest.close)}.`
    : `Price of ${company.name}, one candle a minute: no trades yet.`;

  return (
    <Card title="Price chart">
      <div className={styles.bar}>
        <p className={styles.explain}>One candle a minute. Hollow green closed higher, solid red closed lower.</p>
        <Button
          type="button"
          variant="secondary"
          aria-pressed={indicators}
          onClick={() => setIndicators((on) => !on)}
        >
          Averages and volume
        </Button>
      </div>
      {indicators && (
        <ul className={styles.key} aria-label="Key">
          <Average period={SHORT_PERIOD} have={candles.length} line={styles.short!} />
          <Average period={LONG_PERIOD} have={candles.length} line={styles.long!} />
          <li className={styles.entry}>
            <span className={`${styles.swatch} ${styles.volume}`} aria-hidden="true" />
            <span>Shares traded each minute</span>
          </li>
        </ul>
      )}
      <div className={styles.frame} data-halted={halt !== null} data-live={live}>
        <div ref={plot} role="img" aria-label={description} aria-busy={!trades} className={styles.plot} />
        {/* Laid over the plot's corner, so nothing moves when one shows. */}
        {(!live || halt) && (
          <span className={styles.badges}>
            {halt && <Badge tone="warn">Halted</Badge>}
            {!live && <Badge tone="warn">Not live</Badge>}
          </span>
        )}
        {!trades && (
          <div className={styles.cover} data-placeholder aria-hidden="true">
            Loading
          </div>
        )}
        {trades?.length === 0 && (
          <p className={styles.empty}>No trades in {company.name} yet. The chart starts with the first one.</p>
        )}
      </div>
      {!trades && spokenLoading}
    </Card>
  );
}
