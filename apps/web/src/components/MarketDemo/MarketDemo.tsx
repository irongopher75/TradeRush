import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@trade-rush/ui";
import { DEMO_ORDER_SIZE, DemoMarket } from "../../lib/demoMarket";
import { formatRupees, formatShares } from "../../lib/format";
import styles from "./MarketDemo.module.css";
import { BookView } from "./bookView";

/** An order book to play with before registering: made-up offers, the real rules, no server. */
export function MarketDemo() {
  const [market] = useState(() => new DemoMarket());
  const [now, setNow] = useState(market.snapshot);
  const canvas = useRef<HTMLCanvasElement>(null);
  const price = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const wasHalted = useRef(now.halted);

  useEffect(() => {
    const book = canvas.current!;
    const view = new BookView(book, price.current!, (level) => market.limitOrder(level));
    const isWatched = () => {
      const { top, bottom } = book.getBoundingClientRect();
      return !document.hidden && bottom > 0 && top < window.innerHeight;
    };
    market.start((snapshot, change) => {
      setNow(snapshot);
      view.update(snapshot, change);
    }, isWatched);
    return () => {
      market.stop();
      view.destroy();
    };
  }, [market]);

  // A halt swaps the buttons. Whoever was on one of them goes to the first of the new ones.
  useLayoutEffect(() => {
    if (wasHalted.current === now.halted) return;
    wasHalted.current = now.halted;
    if (document.activeElement !== document.body) return;
    actions.current!.querySelector("button")!.focus({ preventScroll: true });
  }, [now.halted]);

  const { name } = now.companies[now.company]!;
  const last = formatRupees(now.price);

  return (
    <div>
      <div className={styles.companies}>
        {now.companies.map((company, index) => (
          <Button
            key={company.name}
            variant="secondary"
            type="button"
            className={styles.company}
            aria-current={index === now.company ? "true" : undefined}
            onClick={() => market.choose(index)}
          >
            <span className={styles.quote}>
              <span>{company.name}</span> <span>{formatRupees(company.price)}</span>
            </span>{" "}
            <span className={styles.about}>{company.about}</span>
          </Button>
        ))}
      </div>

      <div className={styles.stage}>
        <canvas
          ref={canvas}
          className={styles.book}
          role="img"
          aria-label={`Example order book for ${name}. Last price ${last}. Buyers wait below that price and sellers above it.`}
        />
        <div ref={price} className={styles.price} aria-hidden="true">
          {last}
        </div>
      </div>

      <div className={styles.desk}>
        <div ref={actions} className={styles.actions}>
          {now.halted ? (
            <Button
              key="reopen"
              variant="primary"
              type="button"
              className={styles.solid}
              onClick={() => market.reopen()}
            >
              Reopen the market
            </Button>
          ) : (
            <>
              <Button variant="primary" type="button" onClick={() => market.order("buy")}>
                Buy {DEMO_ORDER_SIZE}
              </Button>
              <Button
                variant="primary"
                type="button"
                className={styles.solid}
                onClick={() => market.order("sell")}
              >
                Sell {DEMO_ORDER_SIZE}
              </Button>
              <Button
                variant="secondary"
                type="button"
                className={styles.limit}
                onClick={() => market.limitOrder()}
              >
                Limit buy at {formatRupees(now.limitPrice)}
              </Button>
            </>
          )}
        </div>
        {/* A bot trading by itself is not read out: it would never stop talking. */}
        <div className={styles.log} aria-live={now.unasked ? "off" : "polite"}>
          {now.log.map(({ id, text }) => (
            <p key={id}>{text}</p>
          ))}
        </div>
        <dl className={styles.account}>
          <div>
            <dt>Cash</dt>
            <dd>{formatRupees(now.cash)}</dd>
          </div>
          <div>
            <dt>{name} shares</dt>
            <dd>{formatShares(now.shares)}</dd>
          </div>
          <div>
            <dt>Net value</dt>
            <dd>{formatRupees(now.netValue)}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
