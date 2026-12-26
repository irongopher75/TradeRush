import { Badge, Card, placeholder, spokenLoading } from "@trade-rush/ui";
import { useFlash } from "../../hooks/useFlash";
import { savingText } from "../../hooks/useSaving";
import { trendOf, type HoldingRow } from "../../lib/calc";
import { formatMoney, formatShares, formatSignedMoney } from "../../lib/format";
import ledger from "../../styles/ledger.module.css";
import styles from "./Holdings.module.css";

export type { HoldingRow };

export interface HoldingsProps {
  /** Null while loading. */
  rows: HoldingRow[] | null;
  /** The companies could not be loaded, so there will be no rows until they are. */
  failed?: boolean;
  /** By stockId, the seconds until your last order in it is saved, from `useSaving`. */
  saving?: Record<string, number>;
}

const FIGURES = ["Shares", "Average paid", "Value now", "Gain or loss"];
const WAITING_ROWS = 3;

function Row({ row, saving }: { row: HoldingRow; saving: number | undefined }) {
  // A trade changes the shares, which is no gain or loss, so only a price move flashes.
  const flash = useFlash(row.value, String(row.quantity));
  return (
    <tr role="row">
      <th role="rowheader" scope="row">
        <span className={ledger.company}>
          <span>{row.name}</span>
          <span className={ledger.saving}>
            {saving !== undefined && <Badge tone="warn">{savingText(saving)}</Badge>}
          </span>
        </span>
      </th>
      <td role="cell" data-label="Shares">
        {/* One child, so a phone's layout keeps the badge beside its count. */}
        <span>
          {row.quantity < 0 && (
            <span className={styles.short}>
              <Badge tone="neutral">Short</Badge>
            </span>
          )}
          <span data-figure>{formatShares(row.quantity)}</span>
        </span>
      </td>
      <td role="cell" data-label="Average paid">
        <span data-figure>{formatMoney(row.averageCost)}</span>
      </td>
      <td role="cell" data-label="Value now">
        <span key={flash.count} data-figure data-flash={flash.direction}>
          {formatMoney(row.value)}
        </span>
      </td>
      <td role="cell" data-label="Gain or loss">
        <span data-trend={trendOf(row.gain)}>{formatSignedMoney(row.gain)}</span>
      </td>
    </tr>
  );
}

function Table({ rows, failed, saving = {} }: HoldingsProps) {
  // Not an alert: the company list has announced the failure already.
  if (!rows && failed) {
    return (
      <p className={styles.error}>
        Your shares cannot be shown because the companies did not load. Use Try again under
        Companies.
      </p>
    );
  }
  if (rows?.length === 0) return <p className={ledger.empty}>You hold no shares.</p>;

  return (
    <table role="table" aria-label="My shares" aria-busy={!rows} className={ledger.table}>
      <thead role="rowgroup">
        <tr role="row">
          {["Company", ...FIGURES].map((title) => (
            <th key={title} role="columnheader" scope="col">
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows
          ? rows.map((row) => <Row key={row.stockId} row={row} saving={saving[row.stockId]} />)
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

export function Holdings(props: HoldingsProps) {
  return (
    <Card title="My shares">
      {!props.rows && !props.failed && spokenLoading}
      <Table {...props} />
      {Boolean(props.rows?.length) && (
        <p className={styles.note}>
          Valued at the average price of the last few minutes, so one trade cannot move it.
        </p>
      )}
    </Card>
  );
}
