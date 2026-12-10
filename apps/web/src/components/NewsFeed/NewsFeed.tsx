import { useEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import type { Company, FeedItem, FeedType } from "@trade-rush/shared";
import { Badge, Card, placeholder, spokenLoading } from "@trade-rush/ui";
import { formatMoney, formatTime } from "../../lib/format";
import { FLASH_MS, prefersReducedMotion } from "../../lib/motion";
import styles from "./NewsFeed.module.css";

export interface NewsFeedProps {
  /** Oldest first, as the store keeps them. Null while loading. */
  items: FeedItem[] | null;
  /** Null until they load. */
  companies: Company[] | null;
  /** What this account received, by feed item id. */
  receipts: Record<string, number>;
  unread: number;
  connected: boolean;
  /** Called while the card is at least half in view with something unread. */
  onSeen: () => void;
  /** Lets the caller move focus to the title. */
  headingRef?: Ref<HTMLHeadingElement>;
}

/** Neutral on purpose: gain, loss, warn and accent keep their own meanings. */
export const FEED_LABELS: Record<FeedType, string> = {
  news: "News",
  rumour: "Rumour — unconfirmed",
  dividend: "Dividend",
  market: "Market",
};

const WAITING_ITEMS = 3;
/** Fine enough that a card taller than the screen still reports filling half of it. */
const THRESHOLDS = Array.from({ length: 21 }, (_, step) => step / 20);

export const symbolOf = (companies: Company[] | null, item: FeedItem) =>
  item.stockId === undefined ? undefined : companies?.find(({ id }) => id === item.stockId)?.symbol;

/** Items that arrived since the last list, and whether they are still lit. Not those it loaded with. */
function useArrivals(items: FeedItem[] | null) {
  const [last, setLast] = useState({ items, fresh: [] as FeedItem[], lit: false });
  if (items !== last.items) {
    const before = last.items;
    const fresh =
      before && items ? items.filter(({ id }) => !before.some((old) => old.id === id)) : [];
    setLast({ items, fresh, lit: fresh.length > 0 });
  }

  // A timer, as in useFlash: a hidden element runs no animation, so `animationend` may never come.
  useEffect(() => {
    if (!last.lit) return;
    const timer = setTimeout(
      () => setLast((now) => (now === last ? { ...now, lit: false } : now)),
      FLASH_MS,
    );
    return () => clearTimeout(timer);
  }, [last]);

  return { fresh: last.fresh, lit: last.lit && !prefersReducedMotion() };
}

/** Whether at least half the element, or half the screen's height of it, is in view. */
function useHalfInView() {
  const ref = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        // One element is observed, so the last entry is how it stands now.
        const { intersectionRatio, intersectionRect } = entries.at(-1)!;
        setInView(intersectionRatio >= 0.5 || intersectionRect.height >= window.innerHeight / 2);
      },
      { threshold: THRESHOLDS },
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return { ref, inView };
}

interface ItemProps {
  item: FeedItem;
  symbol: string | undefined;
  /** Its company's symbol is still loading. */
  waiting: boolean;
  receipt: number | undefined;
  lit: boolean;
}

function Item({ item, symbol, waiting, receipt, lit }: ItemProps) {
  return (
    <li className={styles.item} data-flash={lit ? "new" : undefined}>
      <p className={styles.meta}>
        <Badge tone="neutral">{FEED_LABELS[item.type]}</Badge>
        {(symbol || waiting) && <span className={styles.symbol}>{symbol ?? placeholder}</span>}
        <time className={styles.time} dateTime={new Date(item.postedAt).toISOString()}>
          {formatTime(item.postedAt)}
        </time>
      </p>
      <h3 className={styles.headline}>{item.headline}</h3>
      {item.body && <p className={styles.body}>{item.body}</p>}
      {item.perShare !== undefined && (
        <p className={styles.dividend}>
          <span>
            Paid <span data-figure>{formatMoney(item.perShare)}</span> per share
          </span>
          {receipt !== undefined && (
            <strong className={styles.receipt}>
              {/* What a short paid is the dividend it owed: no loss to colour. */}
              {receipt < 0 ? "You paid" : "You received"}{" "}
              <span data-figure>{formatMoney(Math.abs(receipt))}</span>
            </strong>
          )}
        </p>
      )}
    </li>
  );
}

function Items({
  items,
  companies,
  receipts,
  fresh,
  lit,
}: Pick<NewsFeedProps, "items" | "companies" | "receipts"> & {
  fresh: FeedItem[];
  lit: boolean;
}) {
  if (items?.length === 0) {
    return (
      <p className={styles.empty}>
        No news yet. Announcements appear here the moment they are posted.
      </p>
    );
  }

  return (
    // Focusable so a keyboard can scroll it: its items hold nothing that takes the focus.
    <ul className={styles.list} aria-busy={!items} tabIndex={items ? 0 : undefined}>
      {items
        ? [...items]
            .reverse()
            .map((item) => (
              <Item
                key={item.id}
                item={item}
                symbol={symbolOf(companies, item)}
                waiting={item.stockId !== undefined && !companies}
                receipt={receipts[item.id]}
                lit={lit && fresh.includes(item)}
              />
            ))
        : Array.from({ length: WAITING_ITEMS }, (_, index) => (
            <li key={index} className={styles.item}>
              <p className={styles.meta}>
                {placeholder}
                <span className={styles.time}>{placeholder}</span>
              </p>
              <p className={styles.headline}>{placeholder}</p>
              <p className={styles.body}>{placeholder}</p>
            </li>
          ))}
    </ul>
  );
}

const spoken = (item: FeedItem, symbol: string | undefined) =>
  `${FEED_LABELS[item.type]}${symbol ? `, ${symbol}` : ""}: ${item.headline}`;

export function NewsFeed({
  items,
  companies,
  receipts,
  unread,
  connected,
  onSeen,
  headingRef,
}: NewsFeedProps) {
  const { fresh, lit } = useArrivals(items);
  const { ref, inView } = useHalfInView();

  useEffect(() => {
    if (inView && unread > 0) onSeen();
  }, [inView, unread, onSeen]);

  return (
    <div ref={ref} className={styles.panel}>
      <Card title="News" titleRef={headingRef}>
        {/* Laid over the empty end of the title's line, so nothing moves when they show. */}
        <span className={styles.marks}>
          {unread > 0 && <Badge tone="neutral">{unread} new</Badge>}
          {!connected && items && <Badge tone="warn">Not live</Badge>}
        </span>
        {!items && spokenLoading}
        <Items items={items} companies={companies} receipts={receipts} fresh={fresh} lit={lit} />
      </Card>
      {/* Outside the page's layout, so it is heard even while a phone hides the card. */}
      {createPortal(
        <div aria-live="polite" data-sr-only>
          {fresh.map((item) => spoken(item, symbolOf(companies, item))).join(" ")}
        </div>,
        document.body,
      )}
    </div>
  );
}
