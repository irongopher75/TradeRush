import { useCallback, useEffect, useRef, useState } from "react";
import type { Order, Session, SubmitOrderPayload } from "@trade-rush/shared";
import { Button, Card } from "@trade-rush/ui";
import { BankCard } from "../../components/BankCard/BankCard";
import { BreakBanner } from "../../components/BreakBanner/BreakBanner";
import { CompanyList } from "../../components/CompanyList/CompanyList";
import { ConfirmOrder } from "../../components/ConfirmOrder/ConfirmOrder";
import { GroupCard } from "../../components/GroupCard/GroupCard";
import { Holdings } from "../../components/Holdings/Holdings";
import { MarginCallNotice } from "../../components/MarginCallNotice/MarginCallNotice";
import { NewsFeed } from "../../components/NewsFeed/NewsFeed";
import { NewsStrip } from "../../components/NewsStrip/NewsStrip";
import { OpenOrders } from "../../components/OpenOrders/OpenOrders";
import { OrderTicket } from "../../components/OrderTicket/OrderTicket";
import { PortfolioHeader } from "../../components/PortfolioHeader/PortfolioHeader";
import { PriceChart } from "../../components/PriceChart/PriceChart";
import { PriceLadder } from "../../components/PriceLadder/PriceLadder";
import { RoundCountdown } from "../../components/RoundCountdown/RoundCountdown";
import { useCompanyHistory } from "../../hooks/useCompanyHistory";
import { useGroup } from "../../hooks/useGroup";
import { useNow } from "../../hooks/useNow";
import { useOrderBook, usePrices } from "../../hooks/useOrderBook";
import { usePortfolio } from "../../hooks/usePortfolio";
import { useSaving } from "../../hooks/useSaving";
import { useSocket } from "../../hooks/useSocket";
import { holdingRows, toPaise } from "../../lib/calc";
import { countShares, tradingBlock } from "../../lib/order";
import { useStore } from "../../store/createStore";
import { feedStore, markSeen } from "../../store/feedStore";
import { dismissMarginCall, marketStore } from "../../store/marketStore";
import { lockedReason, roundStore } from "../../store/roundStore";
import { logout } from "../../store/sessionStore";
import styles from "./ParticipantView.module.css";

/** How long a first connection may take before it is worth saying so. */
const CONNECT_PATIENCE_MS = 3000;

/** The trading screen. Holds the live connection for as long as it is shown. */
export function ParticipantView({ session }: { session: Session }) {
  const { submit, cancel, borrow, repay, reloadCompanies } = useSocket(session.token);
  const connected = useStore(marketStore, (state) => state.connected);
  const tradingOpen = useStore(marketStore, (state) => state.tradingOpen);
  const companies = useStore(marketStore, (state) => state.companies);
  const error = useStore(marketStore, (state) => state.error);
  const prices = usePrices();
  const { portfolio, openOrders, marks, priced, value } = usePortfolio();
  const { group, pending: grouping, error: groupError, invite, respond, split } = useGroup();
  // What a member owns is its share of what the group trades with, as the standings count it.
  const ownShare = group.members.find(({ name }) => name === session.teamName)?.share;
  // The card says it is loading until the server has spoken; the ticket reads the fallback.
  const groupKnown = useStore(marketStore, (state) => state.group !== null);
  const saving = useSaving();
  const sending = useStore(marketStore, (state) => state.sending);
  const feed = useStore(feedStore, (state) => state);
  const halts = useStore(marketStore, (state) => state.halts);
  const clockOffset = useStore(marketStore, (state) => state.clockOffset);
  const marginCalls = useStore(marketStore, (state) => state.marginCalls);
  const round = useStore(roundStore, (state) => state);
  const shortLocked = lockedReason(round, "shorting");
  // The server's time, ticking only while a halt counts down.
  const now = useNow(Object.values(halts).some(({ until }) => until !== null)) + clockOffset;

  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const newsHeading = useRef<HTMLHeadingElement>(null);
  /** Set while the list is being brought back for the News card, which then takes the focus. */
  const toNews = useRef(false);
  /** The stylesheet shows the way back only where the company replaces the list. */
  const narrow = () => getComputedStyle(back.current!).display !== "none";
  const showNews = () => {
    newsHeading.current!.scrollIntoView({ block: "start" });
    newsHeading.current!.focus({ preventScroll: true });
  };
  const { pickedId, detail, open, close, keep } = useCompanyHistory(() => {
    if (toNews.current) {
      toNews.current = false;
      // After the browser has put back the list's own scroll position, which it does on Back.
      requestAnimationFrame(showNews);
    } else if (narrow()) list.current!.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
  });
  const [draft, setDraft] = useState<SubmitOrderPayload | null>(null);
  const closeDraft = useCallback(() => setDraft(null), []);
  // The order the confirm step on screen sent, if any, so an answer it can no longer show is kept.
  const shown = useRef<SubmitOrderPayload | null>(null);
  useEffect(() => {
    shown.current = draft;
  }, [draft]);
  const [late, setLate] = useState<string | null>(null);
  const submitDraft = useCallback(
    async (payload: SubmitOrderPayload) => {
      const result = await submit(payload);
      if (!result.ok && shown.current !== payload) {
        const name = marketStore.get().companies?.find(({ id }) => id === payload.stockId)?.name;
        setLate(
          `Your order to ${payload.side} ${countShares(payload.quantity)} of ${name}: ${result.error}`,
        );
      }
      return result;
    },
    [submit],
  );

  const find = (id: string | null | undefined) => companies?.find((company) => company.id === id);
  const selected = find(pickedId) ?? companies?.[0];
  const { book, lastPrice } = useOrderBook(selected?.id ?? "");
  const selectedTrades = useStore(marketStore, (state) => state.trades[selected?.id ?? ""]);
  const drafted = find(draft?.stockId);
  const { book: draftedBook } = useOrderBook(draft?.stockId ?? "");

  // Whether trading was ever seen shut, so that its opening is news and not just a fact.
  const [wasShut, setWasShut] = useState(false);
  if (tradingOpen === false && !wasShut) setWasShut(true);

  const ticketHeading = useRef<HTMLHeadingElement>(null);
  const drafting = useRef(false);
  useEffect(() => {
    // The browser returns the focus to `Review order`, unless the order has left it unusable.
    if (!draft && drafting.current && document.activeElement === document.body) {
      ticketHeading.current?.focus();
    }
    drafting.current = draft !== null;
  }, [draft]);

  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), CONNECT_PATIENCE_MS);
    return () => clearTimeout(timer);
  }, []);
  // The server reports the market on every connection, so a report means one was made.
  const warning = connected
    ? null
    : tradingOpen !== null
      ? "Connection lost. Prices are not live. Reconnecting."
      : slow
        ? "Connecting. Prices are not live yet."
        : null;

  function select(id: string) {
    const takesOver = narrow();
    open(id, takesOver);
    if (!takesOver) return;
    heading.current!.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  /** On a phone showing a company, the list comes back first: the card sits under it. */
  function openNews() {
    if (!(detail && narrow())) return showNews();
    toNews.current = true;
    close();
  }

  const cancelOpen = (order: Order) => cancel({ stockId: order.stockId, orderId: order.id });

  return (
    <main className={styles.page} data-detail={detail}>
      {/* The notices hang from the header, over what is under it, so nothing moves when one comes. */}
      <div className={styles.top}>
        <PortfolioHeader
          teamName={session.teamName}
          value={value === null ? null : toPaise(value * (ownShare ?? 1))}
          group={ownShare === undefined ? undefined : { share: ownShare, value }}
          cashFree={portfolio?.availableCash ?? null}
          connected={connected}
          onLogout={logout}
          round={<RoundCountdown />}
        />
        {marginCalls.length > 0 && (
          <div className={styles.notices}>
            {marginCalls.map((notice) => (
              <MarginCallNotice
                key={notice.id}
                notice={notice}
                companies={companies ?? []}
                onDismiss={dismissMarginCall}
              />
            ))}
          </div>
        )}
      </div>
      <BreakBanner onBreak={group.onBreak} phase={round?.phase} mergersOpen={!lockedReason(round, "mergers")} />
      <NewsStrip
        latest={feed.items?.at(-1) ?? null}
        unread={feed.unread}
        companies={companies}
        onOpen={openNews}
      />
      <div className={styles.floor}>
        <div ref={list} className={styles.companies} data-live={connected}>
          <CompanyList
            live={connected}
            rows={
              companies?.map((company) => ({
                ...company,
                lastPrice: prices[company.id] ?? null,
                halt: halts[company.id] ?? null,
              })) ?? null
            }
            clockOffset={clockOffset}
            error={error}
            selectedId={selected?.id ?? null}
            onSelect={select}
            onRetry={reloadCompanies}
          />
        </div>
        <div className={styles.market}>
          <div className={styles.offers}>
            <div ref={back} className={styles.back}>
              <Button variant="secondary" onClick={close}>
                Back to companies
              </Button>
            </div>
            {selected ? (
              <PriceChart
                key={`chart-${selected.id}`}
                company={selected}
                headingRef={heading}
                trades={selectedTrades}
                live={connected}
                halt={halts[selected.id] ?? null}
              />
            ) : (
              <Card title="Price chart">
                <p className={styles.waiting}>The chart appears once the companies load.</p>
              </Card>
            )}
            {selected ? (
              <PriceLadder
                key={selected.id}
                book={book}
                ownOrders={openOrders ?? []}
                lastPrice={lastPrice}
                live={connected}
              />
            ) : (
              <Card title="Order book">
                <p className={styles.waiting}>Offers appear once the companies load.</p>
              </Card>
            )}
          </div>
          <div className={styles.ledger}>
            <div data-live={connected}>
              <Holdings
                rows={portfolio && priced ? holdingRows(portfolio, companies!, marks) : null}
                failed={error !== null}
                saving={saving}
              />
            </div>
            <div data-live={connected}>
              <OpenOrders
                orders={openOrders}
                companies={companies ?? []}
                connected={connected}
                saving={saving}
                onCancel={cancelOpen}
              />
            </div>
            <BankCard
              portfolio={portfolio}
              connected={connected}
              lockedReason={lockedReason(round, "loans")}
              closed={round?.phase === "ended"}
              onBorrow={borrow}
              onRepay={repay}
            />
            <GroupCard
              group={groupKnown ? group : null}
              connected={connected}
              pending={grouping}
              error={groupError}
              lockedReason={lockedReason(round, "mergers")}
              closed={round?.phase === "ended"}
              onInvite={invite}
              onRespond={respond}
              onSplit={split}
            />
          </div>
        </div>
        <div className={styles.aside}>
          {/* Once it is in use, turning to a narrow screen must not swap it for the list. */}
          <div className={styles.ticket} onFocus={keep}>
            {selected ? (
              <OrderTicket
                company={selected}
                headingRef={ticketHeading}
                book={book}
                mark={marks[selected.id] ?? null}
                ownOrders={openOrders ?? []}
                portfolio={portfolio}
                tradingOpen={tradingOpen}
                halt={halts[selected.id] ?? null}
                now={now}
                connected={connected}
                group={group}
                roundPhase={round?.phase}
                saving={saving[selected.id]}
                sending={Boolean(sending[selected.id])}
                shortLocked={shortLocked}
                onReview={setDraft}
              />
            ) : (
              <Card title="Trade">
                <p className={styles.waiting}>The order ticket appears once the companies load.</p>
              </Card>
            )}
          </div>
          <div className={styles.news}>
            <NewsFeed
              items={feed.items}
              companies={companies}
              receipts={feed.receipts}
              unread={feed.unread}
              connected={connected}
              onSeen={markSeen}
              headingRef={newsHeading}
            />
          </div>
        </div>
      </div>
      {/* Always here, so that what it comes to say is read out. */}
      <p role="status" data-sr-only>
        {wasShut && tradingOpen && !tradingBlock(group, round?.phase) && "Trading is open. You can place orders now."}
      </p>
      {warning && (
        <p className={styles.banner} role="alert">
          {warning}
        </p>
      )}
      {late && (
        <div className={styles.late}>
          <p role="alert">{late}</p>
          <Button variant="secondary" onClick={() => setLate(null)}>
            Dismiss
          </Button>
        </div>
      )}
      {/* Outside both arrangements, so a change of width cannot remount it mid-send. */}
      {draft && drafted && (
        <ConfirmOrder
          draft={draft}
          company={drafted}
          book={draftedBook}
          mark={marks[drafted.id] ?? null}
          ownOrders={openOrders ?? []}
          portfolio={portfolio}
          connected={connected}
          group={group}
          roundPhase={round?.phase}
          shortLocked={shortLocked}
          onSubmit={submitDraft}
          onClose={closeDraft}
        />
      )}
    </main>
  );
}
