import type { Company } from "@trade-rush/shared";
import { Button, Card } from "@trade-rush/ui";
import { useFlash } from "../../hooks/useFlash";
import { changeFrom, trendOf } from "../../lib/calc";
import { formatMoney, formatSignedPercent } from "../../lib/format";
import styles from "./CompanyList.module.css";

/** `lastPrice` is null until it is known. */
export type CompanyRow = Company & { lastPrice: number | null };

export interface CompanyListProps {
  /** Null while loading. */
  rows: CompanyRow[] | null;
  error: string | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Loads the companies again after a failure. */
  onRetry: () => void;
}

const COMPANY_COUNT = 6;
const loading = <span data-placeholder>Loading</span>;

interface RowProps {
  company: CompanyRow;
  selected: boolean;
  onSelect: (id: string) => void;
}

function Row({ company, selected, onSelect }: RowProps) {
  const flash = useFlash(company.lastPrice);
  const { lastPrice, openingPrice } = company;
  // To the hundredth of a percent that is shown, so a shown zero is not colored.
  const change =
    lastPrice === null ? null : Math.round(changeFrom(lastPrice, openingPrice) * 10_000) / 10_000;

  return (
    <li>
      <Button
        variant="secondary"
        className={styles.row}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(company.id)}
      >
        <span className={styles.company}>
          <span className={styles.name}>{company.name}</span>
          <span className={styles.sector}>{company.sector}</span>
        </span>
        <span className={styles.quote}>
          <span key={flash.count} data-figure data-flash={flash.direction}>
            {lastPrice === null ? loading : formatMoney(lastPrice)}
          </span>
          <span
            className={styles.change}
            data-trend={change === null ? undefined : trendOf(change)}
          >
            {change === null ? loading : formatSignedPercent(change)}
          </span>
        </span>
      </Button>
    </li>
  );
}

function Rows({ rows, error, selectedId, onSelect, onRetry }: CompanyListProps) {
  if (error) {
    return (
      <>
        <p className={styles.error} role="alert">
          {error}
        </p>
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      </>
    );
  }
  if (rows?.length === 0) return <p className={styles.empty}>No companies yet.</p>;

  return (
    <ul className={styles.list} aria-busy={!rows}>
      {rows
        ? rows.map((company) => (
            <Row
              key={company.id}
              company={company}
              selected={company.id === selectedId}
              onSelect={onSelect}
            />
          ))
        : Array.from({ length: COMPANY_COUNT }, (_, index) => (
            <li key={index} className={styles.waiting}>
              <span className={styles.company}>
                {loading}
                <span className={styles.sector}>{loading}</span>
              </span>
              <span className={styles.quote}>
                {loading}
                <span className={styles.change}>{loading}</span>
              </span>
            </li>
          ))}
    </ul>
  );
}

export function CompanyList(props: CompanyListProps) {
  return (
    <Card title="Companies">
      <Rows {...props} />
    </Card>
  );
}
