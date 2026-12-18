import { useEffect, useRef, useState } from "react";
import { SUSPENDED_MESSAGE, type CancelOrderPayload, type SubmitOrderPayload } from "@trade-rush/shared";
import { ApiError, apiClient } from "../lib/apiClient";
import {
  borrow,
  cancelOrder,
  createMarketSocket,
  repay,
  submitOrder,
  type MarketClient,
  type OrderResult,
} from "../lib/socketClient";
import { addItem, addReceipt, resetFeed, setRecent } from "../store/feedStore";
import {
  addMarginCalls,
  applyBook,
  applyHalt,
  applyHalts,
  applyRecentTrades,
  applyTrade,
  marketStore,
  markSending,
  patchMarket,
  resetMarket,
} from "../store/marketStore";
import { resetRound } from "../store/roundStore";
import { logout, logoutWithNotice } from "../store/sessionStore";

/**
 * Feeds the market and feed stores for as long as the caller is mounted, and empties it afterwards, so one
 * participant never sees another's data. Call it once, from the participant view.
 */
export function useSocket(token: string) {
  const connection = useRef<{
    socket: MarketClient;
    loadCompanies: () => void;
    /** Whether this connection's account is still the one on screen. */
    active: () => boolean;
  } | null>(null);

  useEffect(() => {
    const socket = createMarketSocket(token);
    // Cleared on leaving, so a late reply cannot touch the next account.
    let active = true;
    let loading = false;

    // The saved history of each company, fetched once per login: the socket sends only the latest trades.
    const historyLoaded = new Set<string>();
    const loadHistory = (stockId: string) => {
      if (historyLoaded.has(stockId)) return;
      historyLoaded.add(stockId);
      apiClient.trades(token, stockId).then(
        (trades) => active && applyRecentTrades(stockId, trades),
        // Not an error for the screen: the chart keeps the socket's recent trades. Tried again on the next connect.
        () => historyLoaded.delete(stockId),
      );
    };

    // Rooms do not survive a disconnect, so this runs on every connection.
    const subscribe = () => {
      if (!socket.connected) return;
      marketStore.get().companies?.forEach(({ id }) => {
        socket.emit("stock:subscribe", id);
        loadHistory(id);
      });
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
      // The organizer suspended this team: say why, and do not try again.
      if (error.message === "suspended") logoutWithNotice(SUSPENDED_MESSAGE);
    });
    // Another login for this team took over; this connection is closed for good, so return to the login screen.
    socket.on("session:replaced", logout);
    socket.on("account:suspended", () => logoutWithNotice(SUSPENDED_MESSAGE));
    socket.on("market:status", ({ tradingOpen }) => patchMarket({ tradingOpen }));
    socket.on("portfolio:update", (portfolio) => patchMarket({ portfolio }));
    socket.on("orders:open", (openOrders) => patchMarket({ openOrders }));
    socket.on("book:update", applyBook);
    socket.on("trades:recent", ({ stockId, trades }) => applyRecentTrades(stockId, trades));
    socket.on("trade:executed", applyTrade);
    socket.on("feed:recent", setRecent);
    socket.on("feed:item", addItem);
    socket.on("dividend:received", addReceipt);
    socket.on("halts:recent", applyHalts);
    socket.on("halt:update", applyHalt);
    socket.on("margin:call", (notice) => addMarginCalls([notice]));
    socket.on("margin:recent", addMarginCalls);

    connection.current = { socket, loadCompanies: () => void loadCompanies(), active: () => active };
    socket.connect();
    void loadCompanies();

    return () => {
      active = false;
      socket.off();
      socket.disconnect();
      resetMarket();
      resetFeed();
      resetRound();
    };
  }, [token]);

  // Stable identities. They are called from user actions, after the effect has run.
  const [actions] = useState(() => {
    // The company is held on screen until the answer comes, so it cannot be sent twice meanwhile.
    async function tracked(stockId: string, send: (socket: MarketClient) => Promise<OrderResult>) {
      const { socket, active } = connection.current!;
      markSending(stockId, 1);
      try {
        return await send(socket);
      } finally {
        if (active()) markSending(stockId, -1);
      }
    }
    return {
      submit: (payload: SubmitOrderPayload) =>
        tracked(payload.stockId, (socket) => submitOrder(socket, payload)),
      cancel: (payload: CancelOrderPayload) =>
        tracked(payload.stockId, (socket) => cancelOrder(socket, payload)),
      // One request id per action, never reused: a resend after a lost answer is the user's call.
      borrow: (amount: number) =>
        borrow(connection.current!.socket, { requestId: crypto.randomUUID(), amount }),
      repay: (amount: number) =>
        repay(connection.current!.socket, { requestId: crypto.randomUUID(), amount }),
      reloadCompanies: () => connection.current!.loadCompanies(),
    };
  });
  return actions;
}
