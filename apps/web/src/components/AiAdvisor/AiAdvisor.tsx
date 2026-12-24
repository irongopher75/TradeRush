import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AI_PROMPT_MAX, AI_WINDOW_MS, type AiStatus } from "@trade-rush/shared";
import { Button, Card } from "@trade-rush/ui";
import { ApiError, apiClient } from "../../lib/apiClient";
import styles from "./AiAdvisor.module.css";

/** How often the chat and the round are refreshed, so a group sees its members' questions. */
const REFRESH_MS = 15_000;

const clock = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * The AI advisor: a chat that is open for 20 minutes per round and a token allowance, shared by a
 * group. Self-contained: it talks to /api/ai only and holds its own state. The server keeps the
 * clock; the countdown here is only a display, corrected by the server's time.
 */
export function AiAdvisor({ token }: { token: string }) {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const log = useRef<HTMLDivElement>(null);

  const take = useCallback((next: AiStatus) => {
    setOffset(next.serverNow - Date.now());
    setStatus(next);
  }, []);

  const refresh = useCallback(async () => {
    try {
      take(await apiClient.aiStatus(token));
    } catch (failure) {
      if (failure instanceof ApiError && failure.status !== 0) setError(failure.message);
    }
  }, [take, token]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const active = status?.phase === "active";
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  const left = status?.endsAt !== undefined ? status.endsAt - (now + offset) : 0;
  // The window just closed on this clock: ask the server, which decides.
  useEffect(() => {
    if (active && left <= 0) void refresh();
  }, [active, left, refresh]);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [status?.messages.length]);

  async function run(action: () => Promise<AiStatus>) {
    setPending(true);
    setError(null);
    try {
      take(await action());
      return true;
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Something went wrong. Try again.");
      return false;
    } finally {
      setPending(false);
    }
  }

  const start = () => run(() => apiClient.aiStart(token));
  async function send(event: FormEvent) {
    event.preventDefault();
    const text = prompt.trim();
    if (!text || pending) return;
    const sent = await run(async () => (await apiClient.aiAsk(token, text)).status);
    if (sent) setPrompt("");
  }

  if (!status) {
    return (
      <Card title="AI advisor">
        <p className={styles.note} role="status">
          {error ?? "Loading the advisor…"}
        </p>
      </Card>
    );
  }
  if (status.phase === "off" || status.phase === "waiting") {
    return (
      <Card title="AI advisor">
        <p className={styles.note} role="status">
          {status.phase === "off" ? "The AI advisor is switched off." : "The advisor is available while the event is running."}
        </p>
      </Card>
    );
  }

  const used = status.tokenBudget - status.tokensLeft;
  return (
    <Card title="AI advisor">
      <div className={styles.body}>
        {status.phase === "not_started" && (
          <>
            <p>
              Ask the advisor about your portfolio and the market. You get {AI_WINDOW_MS / 60_000} minutes per
              round and a limited number of tokens, shared with your group. The clock starts when you press
              Start and does not pause.
            </p>
            <Button variant="primary" pending={pending} onClick={() => void start()}>
              Start my {AI_WINDOW_MS / 60_000} minutes
            </Button>
          </>
        )}
        {status.phase !== "not_started" && (
          <>
            <div className={styles.meters}>
              <span>
                {status.phase === "active" ? (
                  <>
                    Time left <strong data-figure>{clock(left)}</strong>
                  </>
                ) : (
                  <strong>Window closed</strong>
                )}
              </span>
              <label className={styles.tokens}>
                <span>Tokens left {status.tokensLeft.toLocaleString("en-IN")}</span>
                <progress max={status.tokenBudget} value={used} aria-label="Tokens used" />
              </label>
            </div>
            <div ref={log} className={styles.log} role="log" aria-label="Advisor chat" tabIndex={0}>
              {status.messages.length === 0 && <p className={styles.note}>No questions yet.</p>}
              {status.messages.map((message) => (
                <div key={message.id} className={message.role === "user" ? styles.asked : styles.answered}>
                  <span className={styles.who}>{message.role === "user" ? (message.by ?? "You") : "Advisor"}</span>
                  <p>{message.content}</p>
                </div>
              ))}
            </div>
          </>
        )}
        {status.phase === "ended" && (
          <p className={styles.note} role="status">
            {status.endReason === "time"
              ? "Your 20 minutes for this round are over. A new window opens next round."
              : "Your token allowance for this round is used up. A new one opens next round."}
          </p>
        )}
        {status.phase === "active" && (
          <form onSubmit={(event) => void send(event)} className={styles.form}>
            <label htmlFor="ai-prompt" className={styles.note}>
              Your question ({prompt.length}/{AI_PROMPT_MAX})
            </label>
            <textarea
              id="ai-prompt"
              className={styles.input}
              rows={3}
              maxLength={AI_PROMPT_MAX}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              aria-describedby={error ? "ai-error" : undefined}
            />
            <Button variant="primary" type="submit" pending={pending} aria-disabled={prompt.trim() === ""}>
              {pending ? "Thinking…" : "Ask"}
            </Button>
          </form>
        )}
        {error && (
          <p id="ai-error" className={styles.error} role="alert">
            {error}
          </p>
        )}
        <p className={styles.note}>The advisor only suggests. It cannot place orders and can be wrong.</p>
      </div>
    </Card>
  );
}
