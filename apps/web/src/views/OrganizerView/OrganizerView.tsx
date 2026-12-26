import { useRef, useState } from "react";
import { Badge, Button, placeholder } from "@trade-rush/ui";
import { BotsPanel } from "../../components/BotsPanel/BotsPanel";
import { BreakBanner } from "../../components/BreakBanner/BreakBanner";
import { FeedComposer } from "../../components/FeedComposer/FeedComposer";
import { FinalStandings } from "../../components/FinalStandings/FinalStandings";
import { GroupRows } from "../../components/GroupRows/GroupRows";
import { InterestPanel } from "../../components/InterestPanel/InterestPanel";
import { AnswerLine } from "../../components/MarketControls/AnswerLine";
import { MarketControls } from "../../components/MarketControls/MarketControls";
import { answerOf, type Answer } from "../../components/MarketControls/answer";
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
  const [stopping, setStopping] = useState(false);
  const [stopFailure, setStopFailure] = useState<Answer>();
  const halted = state?.halts.halts.length ?? 0;
  const warning =
    connection !== "offline"
      ? null
      : state
        ? "Connection lost. This is the last state the server sent, not live. Reconnecting."
        : "Cannot reach the server. Reconnecting.";

  /** At once, with no question: resuming undoes it, and that is what asks. */
  async function stopTrading() {
    setStopping(true);
    setStopFailure(undefined);
    const result = await send("round:pause", {});
    setStopping(false);
    // Success shows as the state itself.
    if (!result.ok) setStopFailure(answerOf(result));
  }

  return (
    <main className={styles.page}>
      <header className={styles.top}>
        <h1 className={styles.title}>Organizer console</h1>
        <span className={styles.name}>{session?.teamName}</span>
        <Badge tone={CONNECTION[connection].warn ? "warn" : "neutral"}>{CONNECTION[connection].text}</Badge>
        <div className={styles.views} role="group" aria-label="Page">
          <Button variant="secondary" aria-pressed={view === "console"} onClick={() => setView("console")}>
            Console
          </Button>
          <Button variant="secondary" aria-pressed={view === "bots"} onClick={() => setView("bots")}>
            Bots
          </Button>
        </div>
        <Button variant="secondary" onClick={logout}>
          Log out
        </Button>
      </header>
      {/* On screen however far the console is scrolled, so the stop is always one press away. */}
      <div className={styles.bar} role="group" aria-label="Market state">
        <p className={styles.status} data-live={connected}>
          {state ? (
            <>
              <span data-figure>{state.tradingOpen ? "Market open" : "Market not open"}</span>
              <span data-figure>{unsavedText(state.unsaved)}</span>
              {round?.phase === "paused" && <Badge tone="warn">Trading stopped</Badge>}
              {halted > 0 && <Badge tone="warn">{`${halted} halted`}</Badge>}
              {!connected && <Badge tone="warn">Not live</Badge>}
            </>
          ) : (
            placeholder
          )}
        </p>
        <AnswerLine answer={stopFailure} />
        {(round?.phase === "running" || round?.phase === "paused") && (
          <Button
            variant="secondary"
            className={styles.stop}
            pending={stopping}
            aria-disabled={!connected || round.phase === "paused"}
            onClick={() => void stopTrading()}
          >
            Stop trading
          </Button>
        )}
      </div>
      {view === "bots" ? (
        <div className={styles.zone}>
          <BotsPanel bots={state?.bots ?? null} botsOn={state?.botsOn ?? true} live={connected} />
        </div>
      ) : (
        <>
          <BreakBanner onBreak={state?.onBreak ?? false} phase={round?.phase} mergersOpen={!lockedReason(round, "mergers")} />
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
            {state?.result && <FinalStandings result={state.result} />}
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
