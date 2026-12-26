import { useMemo } from "react";
import { FINAL_MARK_WINDOW_MS, MARK_WINDOW_MS, markOf, type Company, type Trade } from "@trade-rush/shared";
import { useStore } from "../store/createStore";
import { marketStore } from "../store/marketStore";
import { roundStore } from "../store/roundStore";

/** A figure for each company whose trades have arrived, by stockId. */
const byCompany = (
  companies: Company[] | null,
  trades: Record<string, Trade[]>,
  figure: (company: Company, trades: Trade[]) => number,
): Record<string, number> =>
  Object.fromEntries(
    (companies ?? []).flatMap((company) => {
      const known = trades[company.id];
      return known ? [[company.id, figure(company, known)]] : [];
    }),
  );

/** The current price of each company: its latest trade's, or the opening price before the first. */
export function usePrices(): Record<string, number> {
  const companies = useStore(marketStore, (state) => state.companies);
  const trades = useStore(marketStore, (state) => state.trades);
  return useMemo(
    () => byCompany(companies, trades, ({ openingPrice }, known) => known.at(-1)?.price ?? openingPrice),
    [companies, trades],
  );
}

/** What a share of each company counts for in wealth and risk, worked out as the server does. */
export function useMarks(): Record<string, number> {
  const companies = useStore(marketStore, (state) => state.companies);
  const trades = useStore(marketStore, (state) => state.trades);
  const ended = useStore(roundStore, (round) => round?.phase === "ended");
  return useMemo(
    () =>
      byCompany(companies, trades, ({ openingPrice }, known) =>
        markOf(known, openingPrice, ended ? FINAL_MARK_WINDOW_MS : MARK_WINDOW_MS),
      ),
    [companies, trades, ended],
  );
}

export function useOrderBook(stockId: string) {
  const book = useStore(marketStore, (state) => state.books[stockId] ?? null);
  const lastPrice = usePrices()[stockId] ?? null;
  return { book, lastPrice };
}
