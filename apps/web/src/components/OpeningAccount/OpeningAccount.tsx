import { COMPANIES, STARTER_SHARES, STARTING_CASH, STARTING_VALUE } from "@trade-rush/shared";
import { formatRupees, formatShares } from "../../lib/format";
import styles from "./OpeningAccount.module.css";

export interface OpeningAccountProps {
  /** Whose account it will be, as the sentence begins: "Bulls" or "Your team". */
  owner: string;
}

/** What every new team starts with, share by share. */
export function OpeningAccount({ owner }: OpeningAccountProps) {
  return (
    <table className={styles.account}>
      <caption>
        {owner} opens with {formatRupees(STARTING_VALUE)}
      </caption>
      <thead>
        <tr>
          <th scope="col">Company</th>
          <th scope="col">Shares</th>
          <th scope="col">Price</th>
          <th scope="col">Value</th>
        </tr>
      </thead>
      <tbody>
        {COMPANIES.map(({ symbol, name, openingPrice }) => (
          <tr key={symbol}>
            <th scope="row">{name}</th>
            <td>{formatShares(STARTER_SHARES)}</td>
            <td>{formatRupees(openingPrice)}</td>
            <td>{formatRupees(STARTER_SHARES * openingPrice)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Cash</th>
          <td colSpan={3}>{formatRupees(STARTING_CASH)}</td>
        </tr>
        <tr>
          <th scope="row">Total</th>
          <td colSpan={3}>{formatRupees(STARTING_VALUE)}</td>
        </tr>
      </tfoot>
    </table>
  );
}
