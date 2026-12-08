import type { CSSProperties, Ref } from "react";
import type { BookSnapshot, Company, PriceLevel } from "@trade-rush/shared";
import { Badge, Card, placeholder, spokenLoading } from "@trade-rush/ui";
import { useFlash } from "../../hooks/useFlash";
import { formatMoney, formatShares } from "../../lib/format";
import styles from "./PriceLadder.module.css";

export interface PriceLadderProps {
  company: Company;
  headingRef?: Ref<HTMLHeadingElement>;
  /** Null while loading. */
  book: BookSnapshot | null;
  /** Null until it is known. */
  lastPrice: number | null;
  live: boolean;
}

const MAX_LEVELS = 8;
const WAITING_LEVELS = 3;

interface SideProps {
  title: string;
  empty: string;
  /** Top to bottom. Null while loading. */
  levels: PriceLevel[] | null;
  largest: number;
}

function Side({ title, empty, levels, largest }: SideProps) {
  return (
    <div role="rowgroup" aria-label={title}>
      <div role="row" className={styles.sideTitle}>
        <span role="columnheader" aria-colspan={2}>
          {title}
        </span>
      </div>
      {!levels &&
        Array.from({ length: WAITING_LEVELS }, (_, index) => (
          <div key={index} role="row" className={styles.row}>
            <span role="cell">{placeholder}</span>
            <span role="cell">{placeholder}</span>
          </div>
        ))}
      {levels?.length === 0 && (
        <div role="row" className={styles.empty}>
          <span role="cell" aria-colspan={2}>
            {empty}
          </span>
        </div>
      )}
      {levels?.map(({ price, quantity }) => (
        <div
          key={price}
          role="row"
          className={`${styles.row} ${styles.level}`}
          style={{ "--depth": `${(quantity / largest) * 100}%` } as CSSProperties}
        >
          <span role="cell" data-figure>
            {formatMoney(price)}
          </span>
          <span role="cell" data-figure>
            {formatShares(quantity)}
          </span>
        </div>
      ))}
    </div>
  );
}

export function PriceLadder({ company, headingRef, book, lastPrice, live }: PriceLadderProps) {
  const flash = useFlash(lastPrice, book?.stockId);
  // Levels arrive best first. Sell offers are turned over so the best sits by the last price.
  const asks = book?.asks.slice(0, MAX_LEVELS).reverse() ?? null;
  const bids = book?.bids.slice(0, MAX_LEVELS) ?? null;
  const largest = Math.max(...[...(asks ?? []), ...(bids ?? [])].map((level) => level.quantity));

  return (
    <Card title={company.name} titleRef={headingRef}>
      <p>
        {company.sector}, {company.risk} risk. {company.profile}
      </p>
      <p className={styles.explain}>
        Sell offers are prices people will sell at. Buy offers are prices people will pay.
      </p>
      {(!book || lastPrice === null) && spokenLoading}
      <div className={styles.ladder}>
        {/* Laid over the empty left of the column headings, so nothing moves when it shows. */}
        {!live && book && (
          <span className={styles.stale}>
            <Badge tone="warn">Not live</Badge>
          </span>
        )}
        <div role="table" aria-label="Offers" aria-busy={!book} data-live={live}>
          <div role="row" className={`${styles.row} ${styles.columns}`}>
            <span role="columnheader">Price</span>
            <span role="columnheader">Shares</span>
          </div>
          <Side title="Sell offers" empty="No sell offers yet." levels={asks} largest={largest} />
          <div role="row" className={`${styles.row} ${styles.last}`}>
            <span role="cell" aria-colspan={2} className={styles.lastPrice}>
              <span className={styles.lastLabel}>Last price</span>
              <span key={flash.count} data-figure data-flash={flash.direction}>
                {lastPrice === null ? placeholder : formatMoney(lastPrice)}
              </span>
            </span>
          </div>
          <Side title="Buy offers" empty="No buy offers yet." levels={bids} largest={largest} />
        </div>
      </div>
    </Card>
  );
}
