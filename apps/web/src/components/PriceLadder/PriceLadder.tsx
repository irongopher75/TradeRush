import type { CSSProperties } from "react";
import type { BookSnapshot, Order, PriceLevel } from "@trade-rush/shared";
import { Badge, Card, placeholder, spokenLoading } from "@trade-rush/ui";
import { useFlash } from "../../hooks/useFlash";
import { blockSize, blocksFor } from "../../lib/blocks";
import { formatMoney, formatShares } from "../../lib/format";
import { countShares } from "../../lib/order";
import styles from "./PriceLadder.module.css";

export interface PriceLadderProps {
  /** Null while loading. */
  book: BookSnapshot | null;
  /** The orders you have waiting, in any company. */
  ownOrders?: Order[];
  /** Null until it is known. */
  lastPrice: number | null;
  live: boolean;
}

/** The best prices shown on each side, the usual market depth. */
const MAX_LEVELS = 5;
const WAITING_LEVELS = 3;

interface SideProps {
  title: string;
  empty: string;
  side: Order["side"];
  /** Lowest price first. Null while loading. */
  levels: PriceLevel[] | null;
  /** How many shares one block stands for. */
  size: number;
  /** How many of the shares waiting at a price are yours. */
  yoursAt: (side: Order["side"], price: number) => number;
}

function Side({ title, empty, side, levels, size, yoursAt }: SideProps) {
  return (
    <div role="rowgroup" aria-label={title} className={styles.side} data-side={side}>
      <div role="row" className={styles.sideTitle}>
        <span role="columnheader" aria-colspan={2}>
          {title}
        </span>
      </div>
      {!levels &&
        Array.from({ length: WAITING_LEVELS }, (_, index) => (
          <div key={index} role="row" className={styles.level}>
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
      {levels?.map(({ price, quantity }) => {
        const yours = yoursAt(side, price);
        return (
          <div
            key={price}
            role="row"
            className={styles.level}
            style={
              {
                "--blocks": blocksFor(quantity, size),
                "--yours": blocksFor(yours, size),
              } as CSSProperties
            }
          >
            <span role="cell" className={styles.price} data-figure>
              {formatMoney(price)}
            </span>
            <span role="cell" className={styles.shares}>
              {yours > 0 && <span className={styles.yours}>{formatShares(yours)} yours</span>}{" "}
              <span data-figure>{formatShares(quantity)}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The order book as blocks: buyers stacked on the left, sellers on the right and the last price
 * between them. The blocks are drawn by the stylesheet from the figures, which stay a table.
 */
export function PriceLadder({ book, ownOrders = [], lastPrice, live }: PriceLadderProps) {
  const flash = useFlash(lastPrice, book?.stockId);
  // Levels arrive best first. Buy offers are turned over so prices rise from left to right.
  const bids = book?.bids.slice(0, MAX_LEVELS).reverse() ?? null;
  const asks = book?.asks.slice(0, MAX_LEVELS) ?? null;
  const size = blockSize(
    Math.max(0, ...[...(bids ?? []), ...(asks ?? [])].map(({ quantity }) => quantity)),
  );
  const yoursAt = (side: Order["side"], price: number) =>
    ownOrders
      .filter(
        (order) => order.stockId === book?.stockId && order.side === side && order.price === price,
      )
      .reduce((sum, order) => sum + order.quantity - order.filledQuantity, 0);
  const shared = { size, yoursAt };

  return (
    <div className={styles.board}>
      <Card title="Order book">
        {/* Laid over the empty end of the title's line, so nothing moves when it shows. */}
        {!live && book && (
          <span className={styles.stale}>
            <Badge tone="warn">Not live</Badge>
          </span>
        )}
        <p className={styles.explain}>
          Black blocks are people waiting to buy, white blocks are people waiting to sell. Yellow is
          yours. One block is {countShares(size)}.
        </p>
        {(!book || lastPrice === null) && spokenLoading}
        <div
          role="table"
          aria-label="Offers"
          aria-busy={!book}
          data-live={live}
          className={styles.book}
        >
          <div role="row" data-sr-only>
            <span role="columnheader">Price</span>
            <span role="columnheader">Shares</span>
          </div>
          <Side
            title="Buy offers"
            side="buy"
            empty="No buy offers yet."
            levels={bids}
            {...shared}
          />
          <div role="row" className={styles.last}>
            <span role="cell" aria-colspan={2}>
              <span className={styles.lastLabel}>Last price</span>
              <span
                key={flash.count}
                className={styles.lastPrice}
                data-figure
                data-flash={flash.direction}
              >
                {lastPrice === null ? placeholder : formatMoney(lastPrice)}
              </span>
            </span>
          </div>
          <Side
            title="Sell offers"
            side="sell"
            empty="No sell offers yet."
            levels={asks}
            {...shared}
          />
        </div>
      </Card>
    </div>
  );
}
