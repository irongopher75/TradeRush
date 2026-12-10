import { useRef, type Ref } from "react";
import type { Company, Halt } from "@trade-rush/shared";
import { Badge, Button, Card, placeholder, spokenLoading } from "@trade-rush/ui";
import { useFlash } from "../../hooks/useFlash";
import { useFocusRescue } from "../../hooks/useFocusRescue";
import { changeFrom, trendOf } from "../../lib/calc";
import { formatMoney, formatSignedPercent, formatTime } from "../../lib/format";
import styles from "./CompanyList.module.css";

/** `lastPrice` is null until it is known; `halt` is null while it trades. */
export type CompanyRow = Company & { lastPrice: number | null; halt: Halt | null };

export interface CompanyListProps {
  /** Null while loading. */
  rows: CompanyRow[] | null;
  error: string | null;
  selectedId: string | null;
  /** Whether the prices are being kept up to date. */
  live: boolean;
  /** The server's clock less this one's, to show when a halt ends in this device's time. */
  clockOffset?: number;
  onSelect: (id: string) => void;
  /** Loads the companies again after a failure. */
  onRetry: () => void;
}

const COMPANY_COUNT = 6;

interface RowProps {
  company: CompanyRow;
  clockOffset: number;
  selected: boolean;
  onSelect: (id: string) => void;
}

function Row({ company, clockOffset, selected, onSelect }: RowProps) {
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
          {/* In the sector's place, so the row does not grow. */}
          <span className={styles.sector}>
            {company.halt ? (
              <Badge tone="warn">
                {company.halt.until === null
                  ? "Halted"
                  : `Halted until ${formatTime(company.halt.until - clockOffset)}`}
              </Badge>
            ) : (
              company.sector
            )}
          </span>
        </span>
        <span className={styles.quote}>
          <span key={flash.count} data-figure data-flash={flash.direction}>
            {lastPrice === null ? placeholder : formatMoney(lastPrice)}
          </span>
          <span
            className={styles.change}
            data-trend={change === null ? undefined : trendOf(change)}
          >
            {change === null ? placeholder : formatSignedPercent(change)}
          </span>
        </span>
      </Button>
    </li>
  );
}

type RowsProps = CompanyListProps & { retryRef: Ref<HTMLButtonElement> };

function Rows({
  rows,
  error,
  selectedId,
  clockOffset = 0,
  onSelect,
  onRetry,
  retryRef,
}: RowsProps) {
  if (error) {
    return (
      <>
        <p className={styles.error} role="alert">
          {error}
        </p>
        <Button ref={retryRef} variant="secondary" onClick={onRetry}>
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
              clockOffset={clockOffset}
              selected={company.id === selectedId}
              onSelect={onSelect}
            />
          ))
        : Array.from({ length: COMPANY_COUNT }, (_, index) => (
            <li key={index} className={styles.waiting}>
              <span className={styles.company}>
                {placeholder}
                <span className={styles.sector}>{placeholder}</span>
              </span>
              <span className={styles.quote}>
                {placeholder}
                <span className={styles.change}>{placeholder}</span>
              </span>
            </li>
          ))}
    </ul>
  );
}

export function CompanyList(props: CompanyListProps) {
  const { rows, error, live } = props;
  const heading = useRef<HTMLHeadingElement>(null);
  const retryRef = useFocusRescue(() => heading.current);
  const loading = !error && (!rows || rows.some(({ lastPrice }) => lastPrice === null));
  const stale = !live && rows?.some(({ lastPrice }) => lastPrice !== null);

  return (
    <div className={styles.panel}>
      <Card title="Companies" titleRef={heading}>
        {/* Laid over the empty end of the title's line, so nothing moves when it shows. */}
        {stale && (
          <span className={styles.stale}>
            <Badge tone="warn">Not live</Badge>
          </span>
        )}
        {loading && spokenLoading}
        <Rows {...props} retryRef={retryRef} />
      </Card>
    </div>
  );
}
