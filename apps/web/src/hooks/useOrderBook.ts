import { useMemo } from "react";
import type { Company, Trade } from "@trade-rush/shared";
import { useStore } from "../store/createStore";
import { marketStore } from "../store/marketStore";

/**
 * The latest trade's price, or the opening price when there has been none. Unknown until the
 * company's recent trades arrive.
 */
const priceOf = (company: Company, trades: Trade[] | undefined) =>
  trades && (trades.at(-1)?.price ?? company.openingPrice);

/** The current price of each company whose trades have arrived, by stockId. */
export function usePrices(): Record<string, number> {
  const companies = useStore(marketStore, (state) => state.companies);
  const trades = useStore(marketStore, (state) => state.trades);
  return useMemo(
    () =>
      Object.fromEntries(
        (companies ?? []).flatMap((company) => {
          const price = priceOf(company, trades[company.id]);
          return price === undefined ? [] : [[company.id, price]];
        }),
      ),
    [companies, trades],
  );
}

export function useOrderBook(stockId: string) {
  const book = useStore(marketStore, (state) => state.books[stockId] ?? null);
  const lastPrice = usePrices()[stockId] ?? null;
  return { book, lastPrice };
}
