import { useId, useRef, useState } from "react";
import { ORDER_NOT_OPEN, type Company, type Order } from "@trade-rush/shared";
import { Badge, Button, Card, placeholder, spokenLoading } from "@trade-rush/ui";
import { useFocusRescue } from "../../hooks/useFocusRescue";
import { savingText } from "../../hooks/useSaving";
import { formatMoney, formatShares } from "../../lib/format";
import type { OrderResult } from "../../lib/socketClient";
import ledger from "../../styles/ledger.module.css";
import styles from "./OpenOrders.module.css";

export interface OpenOrdersProps {
  /** Null while loading. */
  orders: Order[] | null;
  /** Empty until they load. */
  companies: Company[];
  connected: boolean;
  /** By stockId, the seconds until your last order in it is saved, from `useSaving`. */
  saving?: Record<string, number>;
  onCancel: (order: Order) => Promise<OrderResult>;
}

const SIDES = { buy: "Buy", sell: "Sell" } as const;

/** A cancel that did not go through. */
interface Failure {
  order: Order;
  error: string;
}

const nameOf = (companies: Company[], order: Order) =>
  companies.find(({ id }) => id === order.stockId)?.name;

// Only limit orders wait in the market, so there is always a price.
const priceOf = (order: Order) => formatMoney(order.price!);

/** For an order whose row has gone, taking its place to say what happened with it. */
function explain({ order, error }: Failure, name = "this company") {
  const which = `${order.side} order for ${name} at ${priceOf(order)}`;
  return error === ORDER_NOT_OPEN
    ? `Your ${which} was not cancelled: it is no longer open. Check My shares.`
    : `Cancelling your ${which}: ${error}`;
}

interface RowProps {
  order: Order;
  name: string | undefined;
  connected: boolean;
  /** Seconds until your last order in this company is saved; it cannot be cancelled until then. */
  saving: number | undefined;
  error: string | undefined;
  /** Resolves to whether the server agreed. */
  onCancel: (order: Order) => Promise<boolean>;
  /** Where the focus goes if the row leaves with it. */
  elsewhere: () => HTMLElement | null;
}

function Row({ order, name, connected, saving, error, onCancel, elsewhere }: RowProps) {
  const [pending, setPending] = useState(false);
  const rowRef = useFocusRescue(elsewhere);
  const savingId = useId();
  const price = priceOf(order);

  async function cancel() {
    setPending(true);
    // On success it stays pending until the server's next list drops the row.
    if (!(await onCancel(order))) setPending(false);
  }

  return (
    <tr ref={rowRef} role="row">
      <th role="rowheader" scope="row">
        <span className={ledger.company}>
          <span>{name ?? placeholder}</span>
          <span id={savingId} className={ledger.saving}>
            {saving !== undefined && <Badge tone="warn">{savingText(saving)}</Badge>}
          </span>
        </span>
      </th>
      <td role="cell" data-label="Side" className={ledger.words}>
        <span>{SIDES[order.side]}</span>
      </td>
      <td role="cell" data-label="Price">
        <span data-figure>{price}</span>
      </td>
      <td role="cell" data-label="Filled">
        <span data-figure>
          {formatShares(order.filledQuantity)} of {formatShares(order.quantity)}
        </span>
      </td>
      <td role="cell" className={styles.action}>
        <Button
          variant="secondary"
          pending={pending}
          disabled={!connected}
          aria-disabled={saving !== undefined}
          aria-describedby={saving !== undefined ? savingId : undefined}
          aria-label={`Cancel ${order.side} order for ${name ?? "this company"} at ${price}`}
          onClick={cancel}
        >
          Cancel
        </Button>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </td>
    </tr>
  );
}

type TableProps = Pick<OpenOrdersProps, "orders" | "companies" | "connected" | "saving"> & {
  failures: Record<string, Failure>;
} & Pick<RowProps, "onCancel" | "elsewhere">;

function Table({ orders, companies, connected, saving = {}, failures, onCancel, elsewhere }: TableProps) {
  if (orders?.length === 0) return <p className={ledger.empty}>No open orders.</p>;

  return (
    <table role="table" aria-label="Open orders" aria-busy={!orders} className={ledger.table}>
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" scope="col">
            Company
          </th>
          <th role="columnheader" scope="col" className={ledger.words}>
            Side
          </th>
          <th role="columnheader" scope="col">
            Price
          </th>
          <th role="columnheader" scope="col">
            Filled
          </th>
          <th role="columnheader" scope="col">
            <span data-sr-only>Cancel order</span>
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {orders ? (
          orders.map((order) => (
            <Row
              key={order.id}
              order={order}
              name={nameOf(companies, order)}
              connected={connected}
              saving={saving[order.stockId]}
              error={failures[order.id]?.error}
              onCancel={onCancel}
              elsewhere={elsewhere}
            />
          ))
        ) : (
          <tr role="row">
            <th role="rowheader" scope="row">
              {placeholder}
            </th>
            {["Side", "Price", "Filled"].map((title) => (
              <td
                key={title}
                role="cell"
                data-label={title}
                className={title === "Side" ? ledger.words : undefined}
              >
                {placeholder}
              </td>
            ))}
            <td role="cell">{placeholder}</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

interface NoticeProps {
  message: string;
  onDismiss: () => void;
  elsewhere: () => HTMLElement | null;
}

/** A failure whose row has gone, above the list. */
function Notice({ message, onDismiss, elsewhere }: NoticeProps) {
  const noticeRef = useFocusRescue(elsewhere);
  return (
    <div ref={noticeRef} className={styles.notice}>
      <p role="alert">{message}</p>
      <Button variant="secondary" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}

export function OpenOrders({ orders, companies, connected, saving, onCancel }: OpenOrdersProps) {
  // By order id, and kept here rather than in the row: an order can fill and leave the list before
  // the answer to its cancel arrives, and a vanished row would read as cancelled.
  const [failures, setFailures] = useState<Record<string, Failure>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  const toHeading = () => heading.current;
  const loading = !orders || orders.some((order) => !nameOf(companies, order));
  const gone = Object.values(failures).filter(
    (failure) => !orders?.some(({ id }) => id === failure.order.id),
  );

  const forget = (orderId: string) =>
    setFailures((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== orderId)));

  async function cancel(order: Order) {
    forget(order.id);
    const result = await onCancel(order);
    if (!result.ok) {
      setFailures((all) => ({ ...all, [order.id]: { order, error: result.error } }));
    }
    return result.ok;
  }

  return (
    <Card title="Open orders" titleRef={heading}>
      {loading && spokenLoading}
      {gone.map((failure) => (
        <Notice
          key={failure.order.id}
          message={explain(failure, nameOf(companies, failure.order))}
          onDismiss={() => forget(failure.order.id)}
          elsewhere={toHeading}
        />
      ))}
      <Table
        orders={orders}
        companies={companies}
        connected={connected}
        saving={saving}
        failures={failures}
        onCancel={cancel}
        elsewhere={toHeading}
      />
    </Card>
  );
}
