import { portfolioValue } from "../lib/calc";
import { useStore } from "../store/createStore";
import { marketStore } from "../store/marketStore";
import { usePrices } from "./useOrderBook";

export function usePortfolio() {
  const portfolio = useStore(marketStore, (state) => state.portfolio);
  const openOrders = useStore(marketStore, (state) => state.openOrders);
  const loaded = useStore(marketStore, (state) => state.companies !== null);
  const prices = usePrices();
  // Without prices a holding would count as nothing, so there is no value to show yet.
  const value = portfolio && loaded ? portfolioValue(portfolio, prices) : null;
  return { portfolio, openOrders, value };
}
