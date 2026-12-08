import { useMemo } from "react";
import type { Company, Trade } from "@trade-rush/shared";
import { useStore } from "../store/createStore";
import { marketStore } from "../store/marketStore";

/** The latest trade's price, or the opening price before any trade. */
const priceOf = (company: Company, trades: Trade[] | undefined) =>
  trades?.at(-1)?.price ?? company.openingPrice;

/** The current price of every company, by stockId. Empty until the companies load. */
export function usePrices(): Record<string, number> {
  const companies = useStore(marketStore, (state) => state.companies);
  const trades = useStore(marketStore, (state) => state.trades);
  return useMemo(
    () =>
      Object.fromEntries(
        (companies ?? []).map((company) => [company.id, priceOf(company, trades[company.id])]),
      ),
    [companies, trades],
  );
}

/** `stockId` must be one of the loaded companies, otherwise the price is 0. */
export function useOrderBook(stockId: string) {
  const book = useStore(marketStore, (state) => state.books[stockId] ?? null);
  const lastPrice = usePrices()[stockId] ?? 0;
  return { book, lastPrice };
}
