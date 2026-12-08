import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Order, Session, SubmitOrderPayload } from "@trade-rush/shared";
import { Button, Card } from "@trade-rush/ui";
import { CompanyList } from "../../components/CompanyList/CompanyList";
import { ConfirmOrder } from "../../components/ConfirmOrder/ConfirmOrder";
import { Holdings } from "../../components/Holdings/Holdings";
import { OpenOrders } from "../../components/OpenOrders/OpenOrders";
import { OrderTicket } from "../../components/OrderTicket/OrderTicket";
import { PortfolioHeader } from "../../components/PortfolioHeader/PortfolioHeader";
import { PriceLadder } from "../../components/PriceLadder/PriceLadder";
import { useOrderBook, usePrices } from "../../hooks/useOrderBook";
import { usePortfolio } from "../../hooks/usePortfolio";
import { useSocket } from "../../hooks/useSocket";
import { holdingRows } from "../../lib/calc";
import { useStore } from "../../store/createStore";
import { marketStore } from "../../store/marketStore";
import { logout } from "../../store/sessionStore";
import styles from "./ParticipantView.module.css";

/** The trading screen. Holds the live connection for as long as it is shown. */
export function ParticipantView({ session }: { session: Session }) {
  const { submit, cancel, reloadCompanies } = useSocket(session.token);
  const connected = useStore(marketStore, (state) => state.connected);
  const tradingOpen = useStore(marketStore, (state) => state.tradingOpen);
  const companies = useStore(marketStore, (state) => state.companies);
  const error = useStore(marketStore, (state) => state.error);
  const prices = usePrices();
  const { portfolio, openOrders, priced, value } = usePortfolio();

  const [pickedId, setPickedId] = useState<string | null>(null);
  /** On a narrow screen, whether the selected company has taken over from the list. */
  const [detail, setDetail] = useState(false);
  const [draft, setDraft] = useState<SubmitOrderPayload | null>(null);
  const closeDraft = useCallback(() => setDraft(null), []);

  const find = (id: string | null | undefined) => companies?.find((company) => company.id === id);
  const selected = find(pickedId) ?? companies?.[0];
  const { book, lastPrice } = useOrderBook(selected?.id ?? "");
  const drafted = find(draft?.stockId);
  const { book: draftedBook } = useOrderBook(draft?.stockId ?? "");

  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  function select(id: string) {
    flushSync(() => {
      setPickedId(id);
      setDetail(true);
    });
    // The stylesheet shows the way back only where the company replaces the list.
    if (getComputedStyle(back.current!).display === "none") return;
    heading.current!.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function showList() {
    flushSync(() => setDetail(false));
    list.current!.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
  }

  const cancelOpen = (order: Order) => cancel({ stockId: order.stockId, orderId: order.id });

  return (
    <main className={styles.page} data-detail={detail}>
      <PortfolioHeader
        teamName={session.teamName}
        value={value}
        cashFree={portfolio?.availableCash ?? null}
        connected={connected}
        onLogout={logout}
      />
      <div className={styles.floor}>
        <div ref={list} className={styles.companies} data-live={connected}>
          <CompanyList
            rows={
              companies?.map((company) => ({
                ...company,
                lastPrice: prices[company.id] ?? null,
              })) ?? null
            }
            error={error}
            selectedId={selected?.id ?? null}
            onSelect={select}
            onRetry={reloadCompanies}
          />
        </div>
        <div className={styles.offers}>
          <div ref={back} className={styles.back}>
            <Button variant="secondary" onClick={showList}>
              Back to companies
            </Button>
          </div>
          {selected ? (
            <PriceLadder
              key={selected.id}
              company={selected}
              headingRef={heading}
              book={book}
              lastPrice={lastPrice}
              live={connected}
            />
          ) : (
            <Card title="Offers">
              <p className={styles.waiting}>Offers appear once the companies load.</p>
            </Card>
          )}
        </div>
        {/* Once it is in use, turning to a narrow screen must not swap it for the list. */}
        <div className={styles.ticket} onFocus={() => setDetail(true)}>
          {selected ? (
            <OrderTicket
              company={selected}
              book={book}
              ownOrders={openOrders ?? []}
              portfolio={portfolio}
              tradingOpen={tradingOpen}
              connected={connected}
              onReview={setDraft}
            />
          ) : (
            <Card title="Trade">
              <p className={styles.waiting}>The order ticket appears once the companies load.</p>
            </Card>
          )}
        </div>
      </div>
      <div className={styles.ledger}>
        <div data-live={connected}>
          <Holdings
            rows={portfolio && priced ? holdingRows(portfolio, companies!, prices) : null}
          />
        </div>
        <div data-live={connected}>
          <OpenOrders
            orders={openOrders}
            companies={companies ?? []}
            connected={connected}
            onCancel={cancelOpen}
          />
        </div>
      </div>
      {/* The server reports the market on every connection, so a report means one was made. */}
      {!connected && tradingOpen !== null && (
        <p className={styles.banner} role="alert">
          Connection lost. Prices are not live. Reconnecting.
        </p>
      )}
      {/* Outside both arrangements, so a change of width cannot remount it mid-send. */}
      {draft && drafted && (
        <ConfirmOrder
          draft={draft}
          company={drafted}
          book={draftedBook}
          ownOrders={openOrders ?? []}
          portfolio={portfolio}
          connected={connected}
          onSubmit={submit}
          onClose={closeDraft}
        />
      )}
    </main>
  );
}
