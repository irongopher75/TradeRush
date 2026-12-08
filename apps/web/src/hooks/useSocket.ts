import { useEffect, useRef, useState } from "react";
import type { CancelOrderPayload, SubmitOrderPayload } from "@trade-rush/shared";
import { ApiError, apiClient } from "../lib/apiClient";
import {
  cancelOrder,
  createMarketSocket,
  submitOrder,
  type MarketClient,
} from "../lib/socketClient";
import {
  applyBook,
  applyRecentTrades,
  applyTrade,
  marketStore,
  patchMarket,
  resetMarket,
} from "../store/marketStore";
import { logout } from "../store/sessionStore";

/**
 * Feeds the market store for as long as the caller is mounted, and empties it afterwards, so one
 * participant never sees another's data. Call it once, from the participant view.
 */
export function useSocket(token: string) {
  const connection = useRef<{ socket: MarketClient; loadCompanies: () => void } | null>(null);

  useEffect(() => {
    const socket = createMarketSocket(token);
    // Cleared on leaving, so a late reply cannot touch the next account.
    let active = true;
    let loading = false;

    // Rooms do not survive a disconnect, so this runs on every connection.
    const subscribe = () => {
      if (!socket.connected) return;
      marketStore.get().companies?.forEach(({ id }) => socket.emit("stock:subscribe", id));
    };

    const loadCompanies = async () => {
      if (loading) return;
      loading = true;
      patchMarket({ error: null });
      try {
        const companies = await apiClient.companies(token);
        if (!active) return;
        patchMarket({ companies });
        subscribe();
      } catch (error) {
        if (!active) return;
        if (error instanceof ApiError && error.status === 401) logout();
        else patchMarket({ error: (error as Error).message });
      } finally {
        loading = false;
      }
    };

    socket.on("connect", () => {
      patchMarket({ connected: true });
      if (marketStore.get().companies) subscribe();
      else void loadCompanies();
    });
    socket.on("disconnect", () => patchMarket({ connected: false }));
    // Other connection errors are retried by socket.io itself.
    socket.on("connect_error", (error) => {
      if (error.message === "unauthorized") logout();
    });
    socket.on("market:status", ({ tradingOpen }) => patchMarket({ tradingOpen }));
    socket.on("portfolio:update", (portfolio) => patchMarket({ portfolio }));
    socket.on("orders:open", (openOrders) => patchMarket({ openOrders }));
    socket.on("book:update", applyBook);
    socket.on("trades:recent", ({ stockId, trades }) => applyRecentTrades(stockId, trades));
    socket.on("trade:executed", applyTrade);

    connection.current = { socket, loadCompanies: () => void loadCompanies() };
    socket.connect();
    void loadCompanies();

    return () => {
      active = false;
      socket.off();
      socket.disconnect();
      resetMarket();
    };
  }, [token]);

  // Stable identities. They are called from user actions, after the effect has run.
  const [actions] = useState(() => ({
    submit: (payload: SubmitOrderPayload) => submitOrder(connection.current!.socket, payload),
    cancel: (payload: CancelOrderPayload) => cancelOrder(connection.current!.socket, payload),
    reloadCompanies: () => connection.current!.loadCompanies(),
  }));
  return actions;
}
