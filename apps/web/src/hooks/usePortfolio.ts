import { portfolioValue } from "../lib/calc";
import { useStore } from "../store/createStore";
import { marketStore } from "../store/marketStore";
import { usePrices } from "./useOrderBook";

export function usePortfolio() {
  const portfolio = useStore(marketStore, (state) => state.portfolio);
  const openOrders = useStore(marketStore, (state) => state.openOrders);
  const companies = useStore(marketStore, (state) => state.companies);
  const prices = usePrices();
  // Without every price a holding would count as nothing, so there are no figures to show yet.
  const priced = companies !== null && companies.every(({ id }) => id in prices);
  const value = portfolio && priced ? portfolioValue(portfolio, prices) : null;
  return { portfolio, openOrders, priced, value };
}
