import type { Company, FeedItem } from "@trade-rush/shared";
import { Badge, Button } from "@trade-rush/ui";
import { FEED_LABELS, symbolOf } from "../NewsFeed/NewsFeed";
import styles from "./NewsStrip.module.css";

export interface NewsStripProps {
  /** Null until there is an item. */
  latest: FeedItem | null;
  unread: number;
  companies: Company[] | null;
  /** Brings the News card into view. */
  onOpen: () => void;
}

/** The latest headline on one line, on every screen, leading to the News card. */
export function NewsStrip({ latest, unread, companies, onOpen }: NewsStripProps) {
  const symbol = latest && symbolOf(companies, latest);
  return (
    // Always the height of the button, so nothing below moves when the first item arrives.
    <div className={styles.strip}>
      {/* True while the feed loads and while it is empty, so one line serves both. */}
      {!latest && <p className={styles.waiting}>The latest news appears here.</p>}
      {latest && (
        <Button variant="secondary" className={styles.button} onClick={onOpen}>
          <Badge tone="neutral">{FEED_LABELS[latest.type]}</Badge>
          {symbol && <span className={styles.symbol}>{symbol}</span>}
          {/* Cut short on screen only: the button's name keeps all of it. */}
          <span className={styles.headline}>{latest.headline}</span>
          {unread > 0 && (
            <span className={styles.unread}>
              <Badge tone="neutral">{unread} new</Badge>
            </span>
          )}
        </Button>
      )}
    </div>
  );
}
