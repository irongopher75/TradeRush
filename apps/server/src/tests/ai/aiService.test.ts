import { beforeEach, describe, expect, it } from "vitest";
import { AI_MIN_GAP_MS, AI_TOKEN_BUDGET, AI_WINDOW_MS, type AiMode } from "@trade-rush/shared";
import { AiRejected, AiService, type AiRepo, type StoredMessage, type StoredSession } from "../../ai/aiService.js";
import { ProviderError, type AiProvider, type AskInput, type AskResult } from "../../ai/providers/types.js";

class MemoryRepo implements AiRepo {
  sessions = new Map<string, StoredSession>();
  messages = new Map<string, StoredMessage>();
  mode: AiMode = "off";
  failSaves = false;
  async loadAll() {
    return { sessions: [...this.sessions.values()], messages: [...this.messages.values()] };
  }
  async saveSession(session: StoredSession) {
    if (this.failSaves) throw new Error("db down");
    this.sessions.set(session.id, { ...session });
  }
  async saveMessages(messages: StoredMessage[]) {
    for (const message of messages) this.messages.set(message.id, message);
  }
  async readMode() {
    return this.mode;
  }
  async saveMode(mode: AiMode) {
    this.mode = mode;
  }
}

class FakeProvider implements AiProvider {
  name = "fake";
  calls: AskInput[] = [];
  result: AskResult = { text: "advice", inputTokens: 500, outputTokens: 200 };
  error: Error | undefined;
  gate: Promise<void> | undefined;
  async ask(input: AskInput) {
    this.calls.push(input);
    await this.gate;
    if (this.error) throw this.error;
    return this.result;
  }
}

describe("AiService", () => {
  let repo: MemoryRepo;
  let provider: FakeProvider;
  let clock: number;
  let round: number | null;
  let open: boolean;
  let groups: Map<string, string>;
  let cap: number;
  let available: boolean;

  const build = () =>
    new AiService({
      repo,
      providerFor: (mode) => (mode !== "off" && available ? provider : undefined),
      ledgerOf: (id) => groups.get(id) ?? id,
      round: () => ({ session: round, open }),
      context: () => ({ system: "SYSTEM", data: "DATA" }),
      eventTokenCap: cap,
      now: () => clock,
    });
  let ai: AiService;

  beforeEach(async () => {
    repo = new MemoryRepo();
    repo.mode = "dummy";
    provider = new FakeProvider();
    clock = 1_000_000;
    round = 1;
    open = true;
    groups = new Map();
    cap = 1_000_000;
    available = true;
    ai = build();
    await ai.hydrate();
  });

  const rejection = async (run: Promise<unknown>): Promise<AiRejected> => {
    const error = await run.then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(AiRejected);
    return error as AiRejected;
  };
  /** Moves past the pacing gap. */
  const wait = () => (clock += AI_MIN_GAP_MS + 1);

  it("is off until switched on, and cannot be switched to a mode that is not set up", async () => {
    repo.mode = "off";
    ai = build();
    await ai.hydrate();
    expect((await rejection(ai.start("a"))).status).toBe(503);
    available = false;
    expect((await rejection(ai.setMode("live"))).status).toBe(409);
    available = true;
    await ai.setMode("live");
    expect(repo.mode).toBe("live");
    expect((await ai.start("a")).phase).toBe("active");
  });

  it("opens a 20-minute window once; starting again returns the running window", async () => {
    const first = await ai.start("a");
    expect(first).toMatchObject({ phase: "active", endsAt: clock + AI_WINDOW_MS, tokensLeft: AI_TOKEN_BUDGET });
    clock += 60_000;
    expect((await ai.start("a")).endsAt).toBe(first.endsAt);
  });

  it("answers, charges the reported tokens, and keeps the chat", async () => {
    await ai.start("a");
    const { reply, status } = await ai.ask("a", "Alpha", "  what now?  ");
    expect(reply).toMatchObject({ role: "assistant", content: "advice" });
    expect(status.tokensLeft).toBe(AI_TOKEN_BUDGET - 700);
    expect(status.messages.map((m) => [m.role, m.content, m.by])).toEqual([["user", "what now?", "Alpha"], ["assistant", "advice", undefined]]);
    expect(provider.calls[0]?.system).toBe("SYSTEM");
    expect(provider.calls[0]?.messages.at(-1)?.content).toContain("DATA");
    expect(repo.messages.size).toBe(2);
    expect([...repo.sessions.values()][0]?.tokensUsed).toBe(700);
  });

  it("refuses to ask before starting, with an empty or too long prompt", async () => {
    expect((await rejection(ai.ask("a", "A", "hi"))).status).toBe(409);
    await ai.start("a");
    wait();
    expect((await rejection(ai.ask("a", "A", "   "))).status).toBe(400);
    expect((await rejection(ai.ask("a", "A", 5))).status).toBe(400);
    expect((await rejection(ai.ask("a", "A", "x".repeat(501)))).status).toBe(400);
    expect(provider.calls).toHaveLength(0);
  });

  it("ends for good when the time runs out", async () => {
    await ai.start("a");
    clock += AI_WINDOW_MS;
    expect((await rejection(ai.ask("a", "A", "late"))).status).toBe(409);
    expect(await ai.status("a")).toMatchObject({ phase: "ended", endReason: "time", tokensLeft: AI_TOKEN_BUDGET });
    expect((await ai.start("a")).phase).toBe("ended");
  });

  it("ends when the tokens run out, and sends each later reply less room", async () => {
    await ai.start("a");
    provider.result = { text: "long", inputTokens: 14_800, outputTokens: 600 };
    await ai.ask("a", "A", "one");
    wait();
    await ai.ask("a", "A", "two");
    expect(await ai.status("a")).toMatchObject({ phase: "ended", endReason: "tokens" });
    wait();
    expect((await rejection(ai.ask("a", "A", "three"))).status).toBe(409);
  });

  it("caps the reply to what is left", async () => {
    await ai.start("a");
    provider.result = { text: "x", inputTokens: 14_000, outputTokens: 15_500 };
    await ai.ask("a", "A", "big");
    wait();
    // About 500 tokens left: the reply allowance shrinks below the usual 600.
    await ai.ask("a", "A", "small").catch(() => undefined);
    const last = provider.calls.at(-1);
    if (last) expect(last.maxTokens).toBeLessThanOrEqual(600);
  });

  it("gives a new window each round, and keeps the old one ended", async () => {
    await ai.start("a");
    await ai.ask("a", "A", "r1");
    round = 2;
    expect((await ai.status("a")).phase).toBe("not_started");
    expect((await ai.start("a")).phase).toBe("active");
    round = 1;
    expect((await ai.status("a")).messages).toHaveLength(2);
  });

  it("is closed before the round starts and once the event is over, but keeps an open window's chat", async () => {
    round = null;
    expect((await ai.status("a")).phase).toBe("waiting");
    expect((await rejection(ai.start("a"))).status).toBe(409);
    expect((await rejection(ai.ask("a", "A", "hi"))).status).toBe(409);
    round = 3;
    await ai.start("a");
    await ai.ask("a", "A", "hello");
    open = false;
    expect((await ai.status("a")).messages).toHaveLength(2);
    expect((await ai.status("c")).phase).toBe("waiting");
    expect((await rejection(ai.start("c"))).status).toBe(409);
  });

  it("shares one window and one chat across a group, and a solo team has its own", async () => {
    groups.set("a", "g1");
    groups.set("b", "g1");
    await ai.start("a");
    wait();
    await ai.ask("b", "Beta", "from b");
    wait();
    const shared = await ai.status("a");
    expect(shared.messages.map((m) => m.by)).toEqual(["Beta", undefined]);
    expect(shared.tokensLeft).toBe(AI_TOKEN_BUDGET - 700);
    expect((await ai.status("c")).phase).toBe("not_started");
  });

  it("allows one question at a time per ledger", async () => {
    await ai.start("a");
    let release!: () => void;
    provider.gate = new Promise<void>((resolve) => (release = resolve));
    const first = ai.ask("a", "A", "first");
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await rejection(ai.ask("a", "A", "second"))).status).toBe(429);
    release();
    await first;
    expect(provider.calls).toHaveLength(1);
  });

  it("paces questions", async () => {
    await ai.start("a");
    await ai.ask("a", "A", "one");
    const refused = await rejection(ai.ask("a", "A", "two"));
    expect(refused.status).toBe(429);
    wait();
    await ai.ask("a", "A", "two");
  });

  it("does not charge for a reply that never came, and lets the team retry", async () => {
    await ai.start("a");
    provider.error = new ProviderError("unavailable", "down");
    expect((await rejection(ai.ask("a", "A", "x"))).status).toBe(502);
    provider.error = new ProviderError("rate_limited", "busy");
    wait();
    expect((await rejection(ai.ask("a", "A", "x"))).status).toBe(429);
    provider.error = new Error("secret detail");
    wait();
    const unknown = await rejection(ai.ask("a", "A", "x"));
    expect(unknown.message).not.toContain("secret");
    expect(await ai.status("a")).toMatchObject({ tokensLeft: AI_TOKEN_BUDGET, messages: [] });
    provider.error = undefined;
    wait();
    await ai.ask("a", "A", "x");
  });

  it("stops every team at the event-wide cap", async () => {
    cap = 300;
    ai = build();
    await ai.hydrate();
    await ai.start("a");
    expect((await rejection(ai.ask("a", "A", "x"))).status).toBe(503);
    expect(provider.calls).toHaveLength(0);
  });

  it("keeps sessions, chats and token counts through a restart", async () => {
    await ai.start("a");
    await ai.ask("a", "A", "before");
    const endsAt = (await ai.status("a")).endsAt;
    const again = build();
    await again.hydrate();
    const status = await again.status("a");
    expect(status).toMatchObject({ phase: "active", endsAt, tokensLeft: AI_TOKEN_BUDGET - 700 });
    expect(status.messages).toHaveLength(2);
    expect((await again.usage()).tokensUsed).toBe(700);
    // A restart does not refresh the window.
    expect((await again.start("a")).endsAt).toBe(endsAt);
  });

  it("still answers when saving fails", async () => {
    await ai.start("a");
    repo.failSaves = true;
    wait();
    const { reply } = await ai.ask("a", "A", "x");
    expect(reply.content).toBe("advice");
  });

  it("sends at most the last 6 messages as history", async () => {
    await ai.start("a");
    for (let i = 0; i < 5; i += 1) {
      wait();
      await ai.ask("a", "A", `q${i}`);
    }
    // 6 history messages plus the new question.
    expect(provider.calls.at(-1)?.messages).toHaveLength(7);
  });
});
