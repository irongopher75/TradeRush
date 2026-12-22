import { useRef, useState } from "react";
import { Badge, Button, placeholder } from "@trade-rush/ui";
import { BotsPanel } from "../../components/BotsPanel/BotsPanel";
import { BreakBanner } from "../../components/BreakBanner/BreakBanner";
import { FeedComposer } from "../../components/FeedComposer/FeedComposer";
import { GroupRows } from "../../components/GroupRows/GroupRows";
import { InterestPanel } from "../../components/InterestPanel/InterestPanel";
import { MarketControls } from "../../components/MarketControls/MarketControls";
import { RoundCard } from "../../components/RoundCard/RoundCard";
import { TeamsTable } from "../../components/TeamsTable/TeamsTable";
import { useOrganizer } from "../../hooks/useOrganizer";
import { useStore } from "../../store/createStore";
import { lockedReason } from "../../store/roundStore";
import { logout, sessionStore } from "../../store/sessionStore";
import { useCompanies } from "./useCompanies";
import styles from "./OrganizerView.module.css";

const CONNECTION = {
  connected: { text: "Live", warn: false },
  connecting: { text: "Connecting", warn: false },
  offline: { text: "Reconnecting", warn: true },
} as const;

/** Changes the server holds but has not saved: a crash now would lose them. */
const unsavedText = (count: number) =>
  count === 0 ? "All saved" : `${count} ${count === 1 ? "change" : "changes"} waiting to save`;

/** The organizer's one page: the market and the feed on top, the teams and the bank below. */
export function OrganizerView() {
  const session = useStore(sessionStore, (stored) => stored);
  const { state, connection, send } = useOrganizer();
  const { companies, error, retry } = useCompanies(session?.token);
  const [view, setView] = useState<"console" | "bots">("console");
  const connected = connection === "connected";
  const interest = useRef<HTMLDivElement>(null);
  const round = state?.round ?? null;
  const locks = { rumour: lockedReason(round, "rumours"), dividend: lockedReason(round, "dividends") };
  const halted = state?.halts.halts.length ?? 0;
  const warning =
    connection !== "offline"
      ? null
      : state
        ? "Connection lost. This is the last state the server sent, not live. Reconnecting."
        : "Cannot reach the server. Reconnecting.";

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div className={styles.top}>
          <h1 className={styles.title}>Organizer console</h1>
          <span className={styles.name}>{session?.teamName}</span>
          <Badge tone={CONNECTION[connection].warn ? "warn" : "neutral"}>{CONNECTION[connection].text}</Badge>
          <div className={styles.views} role="group" aria-label="Page">
            <Button variant={view === "console" ? "primary" : "secondary"} aria-pressed={view === "console"} onClick={() => setView("console")}>
              Console
            </Button>
            <Button variant={view === "bots" ? "primary" : "secondary"} aria-pressed={view === "bots"} onClick={() => setView("bots")}>
              Bots
            </Button>
          </div>
          <Button variant="secondary" onClick={logout}>
            Log out
          </Button>
        </div>
        <p className={styles.status} data-live={connected}>
          {state ? (
            <>
              <span data-figure>{state.tradingOpen ? "Market open" : "Market not open"}</span>
              <span data-figure>{unsavedText(state.unsaved)}</span>
              {halted > 0 && <Badge tone="warn">{`${halted} halted`}</Badge>}
              {!connected && <Badge tone="warn">Not live</Badge>}
            </>
          ) : (
            placeholder
          )}
        </p>
      </header>
      {view === "bots" ? (
        <div className={styles.zone}>
          <BotsPanel bots={state?.bots ?? null} botsOn={state?.botsOn ?? true} live={connected} />
        </div>
      ) : (
        <>
          <BreakBanner onBreak={state?.onBreak ?? false} ended={state?.round.phase === "ended"} />
          <RoundCard
            round={state?.round ?? null}
            tradingOpen={state?.tradingOpen ?? false}
            connected={connected}
            send={send}
            onInterest={() => interest.current?.focus()}
          />
          <div className={styles.controls}>
            <MarketControls state={state} companies={companies} connected={connected} send={send} />
            <div className={styles.zone}>
              <FeedComposer companies={companies} error={error} connected={connected} onRetry={retry} send={send} locks={locks} />
            </div>
          </div>
          <div data-slot="teams" className={styles.zone}>
            <TeamsTable teams={state?.teams ?? null} live={connected} send={send} />
            <GroupRows groups={state?.groups ?? null} onBreak={state?.onBreak ?? false} connected={connected} send={send} />
            {/* Where the round's interest prompt sends the focus. */}
            <div ref={interest} className={styles.interest} role="group" aria-label="Interest panel" tabIndex={-1}>
              <InterestPanel connected={connected} send={send} />
            </div>
          </div>
        </>
      )}
      {warning && (
        <p className={styles.banner} role="alert">
          {warning}
        </p>
      )}
    </main>
  );
}
