import { portfolioValue } from "../lib/calc";
import { useStore } from "../store/createStore";
import { marketStore } from "../store/marketStore";
import { useMarks } from "./useOrderBook";

export function usePortfolio() {
  const portfolio = useStore(marketStore, (state) => state.portfolio);
  const openOrders = useStore(marketStore, (state) => state.openOrders);
  const companies = useStore(marketStore, (state) => state.companies);
  const marks = useMarks();
  // Without every mark a holding would count as nothing, so there are no figures to show yet.
  const priced = companies !== null && companies.every(({ id }) => id in marks);
  const value = portfolio && priced ? portfolioValue(portfolio, marks) : null;
  return { portfolio, openOrders, marks, priced, value };
}
