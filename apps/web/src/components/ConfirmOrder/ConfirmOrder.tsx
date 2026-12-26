import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type {
  BookSnapshot,
  Company,
  GroupState,
  Order,
  PortfolioSnapshot, RoundBroadcast,
  SubmitOrderPayload,
} from "@trade-rush/shared";
import { Badge, Button } from "@trade-rush/ui";
import { toPaise, trendOf } from "../../lib/calc";
import { formatMoney, formatShares, formatSignedMoney } from "../../lib/format";
import {
  LOADING_PORTFOLIO,
  OFFLINE,
  countShares,
  floatCap,
  noMarket,
  offersFor,
  quoteOrder,
  shortSale,
  shortfall,
  tradingBlock,
} from "../../lib/order";
import type { OrderResult } from "../../lib/socketClient";
import styles from "./ConfirmOrder.module.css";

export interface ConfirmOrderProps {
  /** Read once, on opening: what is on screen is what gets sent. */
  draft: SubmitOrderPayload;
  /** The draft's company, as are `book`'s offers. Given another before sending, this closes. */
  company: Company;
  book: BookSnapshot | null;
  /** What a share counts for (`useMarks`), as the server values a short sale. Null while loading. */
  mark: number | null;
  /** May span every company. */
  ownOrders: Order[];
  portfolio: PortfolioSnapshot | null;
  connected: boolean;
  /** Your group, as the ticket reads it. Absent counts as trading alone. */
  group?: GroupState;
  roundPhase?: RoundBroadcast["phase"];
  /** As the ticket's. */
  shortLocked?: string;
  onSubmit: (draft: SubmitOrderPayload) => Promise<OrderResult>;
  onClose: () => void;
}

const VERBS = { buy: "Buy", sell: "Sell" } as const;
/** A tap this soon after opening is the second of two on `Review order`, not a decision. */
const SETTLE_MS = 500;

interface FiguresProps {
  order: SubmitOrderPayload;
  shares: number;
  total: number;
  portfolio: PortfolioSnapshot;
}

/** What the order does to your money. A market order's figures are estimates. */
function Figures({ order, shares, total, portfolio }: FiguresProps) {
  const market = order.type === "market";

  if (order.side === "buy") {
    const move = formatMoney(toPaise(total * 0.1));
    return (
      <>
        <dl className={styles.figures}>
          <div>
            <dt>Total cost</dt>
            <dd className={styles.total}>
              {market ? "about" : "at most"} <span data-figure>{formatMoney(total)}</span>
            </dd>
          </div>
          <div>
            <dt>Cash left</dt>
            <dd>
              {market ? "about" : "at least"}{" "}
              <span data-figure>{formatMoney(toPaise(portfolio.availableCash - total))}</span>
            </dd>
          </div>
        </dl>
        <p className={styles.caption}>
          If the price moves 10%, these shares gain or lose {market ? "about " : ""}
          <span className={styles.amount}>{move}</span>
        </p>
      </>
    );
  }

  // A short sale has no price paid to compare with, so it shows no average or profit.
  const short = order.quantity > (portfolio.availableHoldings[order.stockId] ?? 0);
  const average = portfolio.averageCost[order.stockId] ?? 0;
  const profit = toPaise(total - average * shares);
  const bound = market ? "about" : profit < 0 ? "at most" : "at least";
  // "At most -₹20.00" reads backwards, so a limit order's loss goes without its sign.
  const amount = !market && profit < 0 ? formatMoney(-profit) : formatSignedMoney(profit);
  // A limit order may sell only some of them, or none.
  const received = market
    ? "Money received"
    : order.quantity === 1
      ? "If the share sells"
      : `If all ${formatShares(order.quantity)} shares sell`;
  return (
    <dl className={styles.figures}>
      <div>
        <dt>{received}</dt>
        <dd className={styles.total}>
          {market ? "about" : "at least"} <span data-figure>{formatMoney(total)}</span>
        </dd>
      </div>
      {!short && (
        <>
          <div>
            <dt>Average price paid</dt>
            <dd>
              <span data-figure>{formatMoney(average)}</span>
            </dd>
          </div>
          <div>
            <dt>{profit > 0 ? "Profit" : profit < 0 ? "Loss" : "Profit or loss"}</dt>
            <dd>
              {bound} <span data-trend={trendOf(profit)}>{amount}</span>
            </dd>
          </div>
        </>
      )}
    </dl>
  );
}

/** What became of an order the server accepted. */
function outcome({ side, type, price, quantity, filledQuantity }: Order) {
  const done = side === "buy" ? "Bought" : "Sold";
  if (filledQuantity >= quantity) {
    return { title: "Filled", detail: `${done} ${countShares(quantity)}.` };
  }
  if (filledQuantity > 0) {
    const rest = type === "market" ? "was cancelled" : "is waiting in the market";
    return {
      title: "Partly filled",
      detail: `${done} ${formatShares(filledQuantity)} of ${formatShares(quantity)}. The rest ${rest}.`,
    };
  }
  if (type === "limit") {
    return {
      title: "Waiting in the market",
      detail: `Your order to ${side} ${countShares(quantity)} at ${formatMoney(price!)} each waits until someone accepts your price.`,
    };
  }
  return {
    title: "Nothing filled",
    detail: `No shares were ${done.toLowerCase()}. The order was cancelled.`,
  };
}

function Result({ id, result }: { id: string; result: OrderResult }) {
  if (!result.ok) {
    return (
      <p id={id} className={styles.warn} role="alert">
        {result.error}
      </p>
    );
  }
  const { title, detail } = outcome(result.order);
  return (
    <div id={id} role="status">
      <h3>{title}</h3>
      <p>{detail}</p>
    </div>
  );
}

export function ConfirmOrder({
  draft,
  company,
  book,
  mark,
  ownOrders,
  portfolio,
  connected,
  group,
  roundPhase,
  shortLocked,
  onSubmit,
  onClose,
}: ConfirmOrderProps) {
  const [order] = useState(draft);
  const [subject] = useState(company);
  const [openedAt] = useState(Date.now);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<OrderResult | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  /** Set before anything re-renders, so no second click can get through. */
  const sent = useRef(false);
  const titleId = useId();
  const blockId = useId();
  const figuresId = useId();
  const resultId = useId();

  // A layout effect, so it closes while still on the page and focus goes back where it was.
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const anotherCompany = company.id !== order.stockId;
  useEffect(() => {
    if (anotherCompany && !sent.current) onClose();
  }, [anotherCompany, onClose]);

  const offers = offersFor(book, ownOrders, order.stockId, order.side);
  const { shares, total } = quoteOrder(order, offers);
  const market = order.type === "market";
  const noOffers = market ? noMarket(offers, order.side) : undefined;
  const short = portfolio ? shortfall(order, total, portfolio, mark, shortLocked) : undefined;
  const overCap = portfolio ? floatCap(order, portfolio.risk) : undefined;
  const block = !connected
    ? OFFLINE
    : (tradingBlock(group, roundPhase) ??
      (!portfolio ? LOADING_PORTFOLIO : (noOffers ?? short?.message ?? overCap)));
  const figures = block === short?.message ? short?.figures : undefined;
  // As the ticket says it: a sell past the free shares, allowed only while margin trading is on.
  const sale =
    !shortLocked && portfolio?.risk.marginOn && mark !== null
      ? shortSale(order, portfolio, mark)
      : undefined;
  const verb = VERBS[order.side];

  async function send(event: MouseEvent<HTMLButtonElement>) {
    // Two taps on `Review order` can land the second one here: neither it nor a slow double
    // click may place an order nobody has read.
    if (sent.current || event.detail > 1 || Date.now() - openedAt < SETTLE_MS) return;
    sent.current = true;
    // Not every browser focuses a clicked button.
    event.currentTarget.focus();
    setSending(true);
    setResult(await onSubmit(order));
  }

  /**
   * The browser has closed the dialog, by Escape or a back gesture. Allowed while sending: the
   * order still goes, and the page reports a refusal that comes after.
   */
  function closed() {
    const element = dialog.current;
    // Heard late after a close that has since been undone.
    if (!element || element.open) return;
    onClose();
  }

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby={titleId}
      tabIndex={-1}
      onClose={closed}
    >
      <h2 id={titleId}>
        {verb} {subject.name}
      </h2>
      <p className={styles.summary}>
        <span>
          {countShares(order.quantity)}
          {market ? ", market order" : ` at ${formatMoney(order.price!)} each, limit order`}
        </span>
        {sale && <Badge tone="neutral">Short sale</Badge>}
      </p>
      {result ? (
        <>
          <Result id={resultId} result={result} />
          <div className={styles.actions}>
            <Button
              key="close"
              variant="primary"
              autoFocus
              aria-describedby={resultId}
              onClick={onClose}
            >
              Close
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className={styles.caption}>
            {market
              ? "Trades now at the best offers. These figures follow the offers as they change."
              : `Trades at your price or ${order.side === "buy" ? "lower" : "higher"}. Anything not traded waits in the market.`}
          </p>
          {portfolio && !noOffers && (
            <div data-live={connected}>
              <Figures order={order} shares={shares} total={total} portfolio={portfolio} />
            </div>
          )}
          {market && !noOffers && shares < order.quantity && (
            <p className={styles.warn}>
              Only {formatShares(shares)} of {formatShares(order.quantity)} shares can trade now.
              The rest will be cancelled.
            </p>
          )}
          {block && !sending && (
            <p id={blockId} className={styles.warn} role="alert">
              {block}
            </p>
          )}
          {figures && !sending && (
            <p id={figuresId} className={styles.warn}>
              {figures}
            </p>
          )}
          <div className={styles.actions}>
            {/* First, so the browser focuses it on opening: Enter held down cannot spend. While
                sending, closing leaves the order to go on, so it no longer says it goes back. */}
            <Button variant="secondary" onClick={onClose}>
              {sending ? "Close" : "Go back"}
            </Button>
            <Button
              variant="primary"
              pending={sending}
              disabled={Boolean(block)}
              aria-describedby={
                block ? [blockId, figures && figuresId].filter(Boolean).join(" ") : undefined
              }
              onClick={send}
            >
              {verb} {countShares(order.quantity)}
            </Button>
          </div>
        </>
      )}
    </dialog>
  );
}
