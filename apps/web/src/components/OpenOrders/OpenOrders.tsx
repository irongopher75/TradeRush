import { useState } from "react";
import type { Company, Order } from "@trade-rush/shared";
import { Button, Card } from "@trade-rush/ui";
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
  onCancel: (order: Order) => Promise<OrderResult>;
}

const SIDES = { buy: "Buy", sell: "Sell" } as const;
const loading = <span data-placeholder>Loading</span>;

type RowProps = Pick<OpenOrdersProps, "connected" | "onCancel"> & {
  order: Order;
  name: string | undefined;
};

function Row({ order, name, connected, onCancel }: RowProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only limit orders wait in the market, so there is always a price.
  const price = formatMoney(order.price!);

  async function cancel() {
    setPending(true);
    setError(null);
    const result = await onCancel(order);
    // On success it stays pending until the server's next list drops the row.
    if (result.ok) return;
    setError(result.error);
    setPending(false);
  }

  return (
    <tr role="row">
      <th role="rowheader" scope="row" className={styles.name}>
        {name ?? loading}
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

function Table({ orders, companies, connected, onCancel }: OpenOrdersProps) {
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
            <span className={ledger.hidden}>Cancel order</span>
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {orders ? (
          orders.map((order) => (
            <Row
              key={order.id}
              order={order}
              name={companies.find(({ id }) => id === order.stockId)?.name}
              connected={connected}
              onCancel={onCancel}
            />
          ))
        ) : (
          <tr role="row">
            <th role="rowheader" scope="row">
              {loading}
            </th>
            {["Side", "Price", "Filled"].map((title) => (
              <td
                key={title}
                role="cell"
                data-label={title}
                className={title === "Side" ? ledger.words : undefined}
              >
                {loading}
              </td>
            ))}
            <td role="cell">{loading}</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

export function OpenOrders(props: OpenOrdersProps) {
  return (
    <Card title="Open orders">
      <Table {...props} />
    </Card>
  );
}
