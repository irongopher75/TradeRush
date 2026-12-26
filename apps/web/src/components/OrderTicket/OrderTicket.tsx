import { useId, useState, type FormEvent, type Ref } from "react";
import {
  BREAKER_MOVE,
  MAX_ORDER_PRICE,
  MAX_ORDER_QUANTITY,
  type BookSnapshot,
  type Company,
  type GroupState,
  type Halt,
  type Order,
  type OrderSide,
  type OrderType,
  type PortfolioSnapshot,
  type RoundBroadcast,
  type SubmitOrderPayload,
} from "@trade-rush/shared";
import { Badge, Button, Card, TextField, placeholder, spokenLoading } from "@trade-rush/ui";
import { savingText } from "../../hooks/useSaving";
import { formatCountdown, formatMoney, formatShares } from "../../lib/format";
import {
  LOADING_PORTFOLIO,
  OFFLINE,
  noMarket,
  floatCap,
  offersFor,
  quoteOrder,
  selfCross,
  shortSale,
  shortfall,
  tradingBlock,
} from "../../lib/order";
import styles from "./OrderTicket.module.css";

export interface OrderTicketProps {
  company: Company;
  /** Lets the caller move focus to the ticket's heading. */
  headingRef?: Ref<HTMLHeadingElement>;
  /** Null while loading. */
  book: BookSnapshot | null;
  /** What a share counts for (`useMarks`), as the server values a short sale. Null while loading. */
  mark: number | null;
  /** May span every company. */
  ownOrders: Order[];
  /** Null while loading. */
  portfolio: PortfolioSnapshot | null;
  /** Null until the server has said. */
  tradingOpen: boolean | null;
  /** This company's halt, if it is halted. */
  halt: Halt | null;
  /** The server's time now, in ms, kept up to date while a halt counts down. */
  now: number;
  connected: boolean;
  /** Your group: a break stops everyone. Absent counts as trading alone. */
  group?: GroupState;
  /** The round's phase: orders are taken only while it runs. Undefined until the server has said. */
  roundPhase?: RoundBroadcast["phase"];
  /** Seconds until your last order in this company is saved, from `useSaving`. */
  saving?: number;
  /** An order or cancel of yours in this company still awaits the server's answer. */
  sending?: boolean;
  /** The server's refusal of a short sale while the round keeps short selling locked. */
  shortLocked?: string;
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

/** Why a halted company cannot be traded, and for how long, never counting below nothing. */
function haltText(name: string, { until }: Halt, now: number): string {
  if (until === null) return `Trading in ${name} is halted by the organizers.`;
  const left = until - now;
  return `Trading in ${name} is halted. It resumes in ${left > 0 ? formatCountdown(left) : "a moment"}.`;
}

function Ticket({
  company,
  headingRef,
  book,
  mark,
  ownOrders,
  portfolio,
  tradingOpen,
  halt,
  now,
  connected,
  group,
  roundPhase,
  saving,
  sending,
  shortLocked,
  onReview,
}: OrderTicketProps) {
  const [side, setSide] = useState<OrderSide>("buy");
  // Limit first: it never trades at a worse price than the one typed.
  const [type, setType] = useState<OrderType>("limit");
  const [quantityText, setQuantityText] = useState("");
  const [priceText, setPriceText] = useState("");
  const reasonId = useId();
  const marketId = useId();
  const quantityId = useId();
  const priceId = useId();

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
    draft && portfolio
      ? shortfall(draft, quoteOrder(draft, offers).total, portfolio, mark, shortLocked)
      : undefined;
  const sale =
    draft && !shortLocked && portfolio?.risk.marginOn && mark !== null
      ? shortSale(draft, portfolio, mark)
      : undefined;

  const marketStop = tradingBlock(group, roundPhase);
  const reason = !connected
    ? OFFLINE
    : tradingOpen === false
      ? "Trading has not started yet."
      : tradingOpen === null
        ? "Checking whether trading is open."
        : marketStop
          ? marketStop
          : halt
          ? haltText(company.name, halt, now)
          : !portfolio
          ? LOADING_PORTFOLIO
          : sending
            ? `Your last order in ${company.name} is still being sent.`
            : saving !== undefined
              ? `Your last order in ${company.name} is not saved yet. ${saving > 0 ? `Wait about ${saving}s.` : `${savingText(0)}.`}`
            : !typedQuantity
            ? "Enter the number of shares."
            : type === "limit" && !typedPrice
              ? "Enter a price per share."
              : undefined;
  const noOffersForIt = type === "market" && Boolean(marketBlock);
  // Said before review, so a placed order is not refused for it.
  const crossing = draft ? selfCross(draft, ownOrders) : undefined;
  const overCap = draft && portfolio ? floatCap(draft, portfolio.risk) : undefined;
  const blocked = Boolean(reason || short || crossing || overCap) || noOffersForIt || !draft;

  const quantityError = typedQuantity && !quantity ? BAD_QUANTITY : (short?.message ?? overCap);
  const priceError =
    type === "limit" && typedPrice && !price
      ? Number(typedPrice) > MAX_ORDER_PRICE
        ? `The highest price is ${formatMoney(MAX_ORDER_PRICE)}.`
        : BAD_PRICE
      : crossing;
  // Why the button is shut: the ticket's own reason, and what is wrong in a field.
  const describedBy = [
    reason ? reasonId : noOffersForIt && marketNote ? marketId : undefined,
    quantityError && `${quantityId}-error`,
    priceError && `${priceId}-error`,
  ]
    .filter(Boolean)
    .join(" ");

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!blocked) onReview(draft!);
  }

  const free =
    side === "buy"
      ? portfolio && formatMoney(portfolio.availableCash)
      : portfolio && formatShares(Math.max(0, portfolio.availableHoldings[company.id] ?? 0));

  return (
    <Card title={`Trade ${company.name}`} titleRef={headingRef}>
      <form onSubmit={submit} noValidate>
        <fieldset className={styles.fields} disabled={tradingOpen !== true || halt !== null || Boolean(marketStop)}>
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
                aria-pressed={type === value}
                disabled={value === "market" && Boolean(marketBlock)}
                onClick={() => setType(value)}
              >
                {label}
                <span data-sr-only>{explain}</span>
              </Button>
            ))}
            {/* The chosen type's words only, to keep the ticket short; each button still reads out its own. */}
            <p className={styles.note} aria-hidden="true">
              {TYPES.find(({ value }) => value === type)!.explain}
            </p>
            {marketNote && (
              <p id={marketId} className={styles.note}>
                {marketNote}
              </p>
            )}
          </div>
          <p className={styles.free} data-live={connected}>
            <span className={styles.freeLabel}>
              {side === "buy" ? "Cash free" : "Shares free"}
              {sale && <Badge tone="neutral">Short sale</Badge>}
            </span>
            <span data-figure>{free ?? placeholder}</span>
            {free === null && spokenLoading}
          </p>
          <div className={styles.entries}>
            <TextField
              id={quantityId}
              label="Shares"
              inputMode="numeric"
              autoComplete="off"
              value={quantityText}
              onChange={(event) => setQuantityText(event.target.value)}
              hint={
                short?.figures ??
                (sale && !short ? `You can short about ${formatMoney(sale.allowanceLeft)} more.` : undefined)
              }
              error={quantityError}
            />
            {type === "limit" && (
              <TextField
                id={priceId}
                label="Price per share (₹)"
                inputMode="decimal"
                autoComplete="off"
                value={priceText}
                onChange={(event) => setPriceText(event.target.value)}
                hint={`Within ${BREAKER_MOVE * 100}% of the recent price.`}
                error={priceError}
              />
            )}
          </div>
          <Button
            type="submit"
            variant="primary"
            disabled={blocked}
            aria-describedby={describedBy || undefined}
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
