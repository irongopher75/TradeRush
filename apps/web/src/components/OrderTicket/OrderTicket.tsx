import { useId, useState, type FormEvent } from "react";
import {
  MAX_ORDER_PRICE,
  MAX_ORDER_QUANTITY,
  type BookSnapshot,
  type Company,
  type Order,
  type OrderSide,
  type OrderType,
  type PortfolioSnapshot,
  type SubmitOrderPayload,
} from "@trade-rush/shared";
import { Button, Card, TextField } from "@trade-rush/ui";
import { formatMoney, formatShares } from "../../lib/format";
import {
  LOADING_PORTFOLIO,
  OFFLINE,
  noMarket,
  offersFor,
  quoteOrder,
  shortfall,
} from "../../lib/order";
import styles from "./OrderTicket.module.css";

export interface OrderTicketProps {
  company: Company;
  /** Null while loading. */
  book: BookSnapshot | null;
  /** May span every company. */
  ownOrders: Order[];
  /** Null while loading. */
  portfolio: PortfolioSnapshot | null;
  /** Null until the server has said. */
  tradingOpen: boolean | null;
  connected: boolean;
  onReview: (draft: SubmitOrderPayload) => void;
}

const SIDES: { value: OrderSide; label: string }[] = [
  { value: "buy", label: "Buy" },
  { value: "sell", label: "Sell" },
];
const TYPES: { value: OrderType; label: string; explain: string }[] = [
  { value: "market", label: "Market", explain: "Trades now at the best offers." },
  { value: "limit", label: "Limit", explain: "Waits until someone accepts your price." },
];
const BAD_QUANTITY = `Enter a whole number of shares from 1 to ${formatShares(MAX_ORDER_QUANTITY)}.`;
const BAD_PRICE = "Enter a price above ₹0, with at most two decimals.";
const loading = <span data-placeholder>Loading</span>;

/** NaN unless the text is a number of shares the server will take. */
function toQuantity(text: string): number {
  const quantity = /^\d+$/.test(text) ? Number(text) : NaN;
  return quantity >= 1 && quantity <= MAX_ORDER_QUANTITY ? quantity : NaN;
}

/** NaN unless the text is a price the server will take. */
function toPrice(text: string): number {
  const price = /^\d*\.?\d{0,2}$/.test(text) ? Number(text) : NaN;
  return price > 0 && price <= MAX_ORDER_PRICE ? price : NaN;
}

function Ticket({
  company,
  book,
  ownOrders,
  portfolio,
  tradingOpen,
  connected,
  onReview,
}: OrderTicketProps) {
  const [side, setSide] = useState<OrderSide>("buy");
  // Limit first: it never trades at a worse price than the one typed.
  const [type, setType] = useState<OrderType>("limit");
  const [quantityText, setQuantityText] = useState("");
  const [priceText, setPriceText] = useState("");
  const reasonId = useId();
  const marketId = useId();

  const typedQuantity = quantityText.trim();
  const typedPrice = priceText.trim();
  const quantity = toQuantity(typedQuantity);
  const price = toPrice(typedPrice);
  const draft: SubmitOrderPayload | null =
    quantity && (type === "market" || price)
      ? { stockId: company.id, side, type, quantity, ...(type === "limit" && { price }) }
      : null;

  const offers = offersFor(book, ownOrders, company.id, side);
  const marketBlock = noMarket(offers, side);
  // Before the market opens there are no offers to speak of; the ticket says why it is shut.
  const marketNote = tradingOpen ? marketBlock : undefined;
  const short =
    draft && portfolio ? shortfall(draft, quoteOrder(draft, offers).total, portfolio) : undefined;

  const reason = !connected
    ? OFFLINE
    : tradingOpen === false
      ? "Trading has not started yet."
      : tradingOpen === null
        ? "Checking whether trading is open."
        : !portfolio
          ? LOADING_PORTFOLIO
          : !typedQuantity
            ? "Enter the number of shares."
            : type === "limit" && !typedPrice
              ? "Enter a price per share."
              : undefined;
  const noOffersForIt = type === "market" && Boolean(marketBlock);
  const blocked = Boolean(reason || short) || noOffersForIt || !draft;

  const priceError =
    typedPrice && !price
      ? Number(typedPrice) > MAX_ORDER_PRICE
        ? `The highest price is ${formatMoney(MAX_ORDER_PRICE)}.`
        : BAD_PRICE
      : undefined;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!blocked) onReview(draft!);
  }

  const free =
    side === "buy"
      ? portfolio && formatMoney(portfolio.availableCash)
      : portfolio && formatShares(portfolio.availableHoldings[company.id] ?? 0);

  return (
    <Card title={`Trade ${company.name}`}>
      <form onSubmit={submit} noValidate>
        <fieldset className={styles.fields} disabled={tradingOpen !== true}>
          <div role="group" aria-label="Buy or sell" className={styles.sides}>
            {SIDES.map(({ value, label }) => (
              <Button
                key={value}
                type="button"
                variant="secondary"
                aria-pressed={side === value}
                onClick={() => setSide(value)}
              >
                {label}
              </Button>
            ))}
          </div>
          <div role="group" aria-label="Order type" className={styles.types}>
            {TYPES.map(({ value, label, explain }) => (
              <Button
                key={value}
                type="button"
                variant="secondary"
                className={styles.type}
                aria-pressed={type === value}
                disabled={value === "market" && Boolean(marketBlock)}
                onClick={() => setType(value)}
              >
                <span className={styles.typeName}>{label}</span>
                <span className={styles.caption}>{explain}</span>
              </Button>
            ))}
            {marketNote && (
              <p id={marketId} className={styles.note}>
                {marketNote}
              </p>
            )}
          </div>
          <p className={styles.free} data-live={connected}>
            <span className={styles.caption}>{side === "buy" ? "Cash free" : "Shares free"}</span>
            <span data-figure>{free ?? loading}</span>
          </p>
          <TextField
            label="Shares"
            inputMode="numeric"
            autoComplete="off"
            value={quantityText}
            onChange={(event) => setQuantityText(event.target.value)}
            error={typedQuantity && !quantity ? BAD_QUANTITY : short}
          />
          {type === "limit" && (
            <TextField
              label="Price per share (₹)"
              inputMode="decimal"
              autoComplete="off"
              value={priceText}
              onChange={(event) => setPriceText(event.target.value)}
              error={priceError}
            />
          )}
          <Button
            type="submit"
            variant="primary"
            disabled={blocked}
            aria-describedby={
              reason ? reasonId : noOffersForIt && marketNote ? marketId : undefined
            }
          >
            Review order
          </Button>
        </fieldset>
        {reason && (
          <p id={reasonId} className={styles.note}>
            {reason}
          </p>
        )}
      </form>
    </Card>
  );
}

/** Remounted for each company, so nothing typed for one can be sent for another. */
export function OrderTicket(props: OrderTicketProps) {
  return <Ticket key={props.company.id} {...props} />;
}
