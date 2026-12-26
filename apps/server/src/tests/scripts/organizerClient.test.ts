import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { Company, FeedItem, Session } from "@trade-rush/shared";
import { createApp } from "../../api/app.js";
import { prisma } from "../../db/client.js";
import * as saveWrite from "../../db/repositories/saveWrite.js";
import {
  chargeInterest,
  closeRound,
  extendStep,
  haltMarket,
  login,
  overrideFeature,
  payDividend,
  resumeMarket,
  roundControl,
  runTool,
  send,
  setBots,
  setBreak,
  setMargin,
  skipStep,
  splitTeam,
} from "../../scripts/organizerClient.js";
import { ask, confirm } from "../../scripts/prompt.js";
import type { BankService } from "../../services/bankService.js";
import { BotService } from "../../services/botService.js";
import type { HaltService } from "../../services/haltService.js";
import { AuthError, signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import type { GroupService } from "../../services/groupService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { RoundService } from "../../services/roundService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, createMarket, groupsFor, haltsFor, NETWORK_TIMEOUT_MS, noOrderLimit } from "../fixtures.js";

// The tools ask on the terminal; here the test answers.
vi.mock("../../scripts/prompt.js", () => ({ ask: vi.fn(), confirm: vi.fn() }));

const SECRET = "test-secret";
const PASSPHRASE = "a long enough passphrase";
const HEADLINE = "organizer-client-test";
/** Short waits keep the silent cases quick; the real defaults are 15 s and 2 s. */
const FAST = { ackTimeoutMs: 400, retryDelayMs: 20 };

describe("organizer command-line client", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let url: string;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let token: string;
  let observer: ClientSocket | undefined;
  const seen: FeedItem[] = [];
  const posted = new Set<string>();
  /** How many of the next answers the server swallows, so the client hears nothing. */
  let dropAnswers = 0;
  const requestIds: string[] = [];
  /** Every organizer request the server received, answered or not. */
  const packets: { event: string; payload: Record<string, unknown> }[] = [];
  let bank: BankService;
  let halts: HaltService;
  let bots: BotService;
  let groups: GroupService;
  let round: RoundService;

  beforeAll(async () => {
    market = await createMarket([{ name: "alice", cash: 1000, shares: 0 }], () => true, saveWrite.save);
    const company: Company = {
      id: market.stockId, symbol: "TEST", name: "Test stock", sector: "Test", risk: "low", profile: "Test", openingPrice: 100,
    };
    const feed = new FeedService({
      writes: market.writes,
      entities: market.entities,
      companies: [company],
      lastPrice: () => undefined,
      isTradingOpen: () => true,
      resting: () => market!.orders.resting(),
    });
    const app = createApp({
      auth: {
        register: async () => { throw new Error("unused"); },
        login: async () => { throw new Error("unused"); },
        nameStatus: async () => { throw new Error("unused"); },
        organizerLogin: async (request) => {
          const { name, passphrase } = request as { name: string; passphrase: string };
          if (passphrase !== PASSPHRASE) throw new AuthError(401, "Wrong name or passphrase.");
          const session: Session = { token: signToken({ role: "admin", teamName: name }, SECRET), teamName: name, role: "admin" };
          return session;
        },
      },
      verifyToken: (value) => verifyToken(value, SECRET),
      listCompanies: async () => [company],
      listTrades: async () => [],
      corsOrigin: "*",
    });
    // Every row the tools make is deleted afterwards.
    const push = market.writes.push.bind(market.writes);
    market.writes.push = (entry, keys) => {
      if ("feed" in entry) posted.add(entry.feed.item.id);
      push(entry, keys);
    };
    bank = bankFor(market);
    halts = haltsFor(market, feed);
    // Never created here: only the switch is exercised, with ids no real bot has.
    bots = new BotService({
      orders: market.orders, entities: market.entities, feed, companies: [company],
      priceOf: () => 100, writes: market.writes, requests: new RequestMemory(),
      ids: { momentum: `TEST-bot-momentum-${randomUUID()}`, contrarian: `TEST-bot-contrarian-${randomUUID()}` },
    });
    groups = groupsFor(market, feed);
    // In memory: no saved `round` row may be left behind for a server to pick up.
    round = new RoundService({
      restarts: { capture: () => undefined, restore: () => undefined, forgetAfter: () => undefined },
      config: { sessions: 3, blocks: 3, blockMs: 18 * 60_000, breakMs: 3 * 60_000, intermissionMs: 12 * 60_000 },
      now: Date.now,
      groups: { applyBreak: () => undefined },
      bank: { setMarginOn: () => undefined },
      bots: { setOn: () => undefined },
      isTradingOpen: () => true,
      ledger: { save: async () => undefined, load: async () => null },
      requests: new RequestMemory(),
      announce: () => undefined,
      standings: () => [],
      onChange: () => undefined,
      overrideEnabled: true,
      timeScale: 1,
    });
    httpServer = createServer(app);
    io = createSocketServer(httpServer, { orderLimiter: noOrderLimit(),
      orders: market.orders,
      feed,
      bank,
      calls: callsFor(market),
      halts,
      bots,
      groups,
      round,
      market: { isOpen: true },
      verifyToken: (value) => verifyToken(value, SECRET),
      corsOrigin: "*",
    });
    // A packet middleware that swallows the answer, so the client sees a connection that never replies.
    io.on("connection", (socket) => {
      socket.use((packet, next) => {
        const payload = packet[1] as { requestId?: string } | undefined;
        if (payload?.requestId) requestIds.push(payload.requestId);
        if (payload?.requestId) packets.push({ event: packet[0], payload: payload as Record<string, unknown> });
        const ack = packet[2];
        if (typeof ack === "function" && dropAnswers > 0) {
          dropAnswers -= 1;
          packet[2] = () => undefined;
        }
        next();
      });
    });
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    url = `http://localhost:${(httpServer.address() as { port: number }).port}`;
    token = (await login(url, "Org", PASSPHRASE)).token;
    observer = ioClient(url, { auth: { token }, forceNew: true });
    observer.on("feed:item", (item: FeedItem) => seen.push(item));
    await new Promise<void>((resolve) => observer!.once("feed:recent", () => resolve()));
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    round?.stop();
    halts?.stop();
    observer?.disconnect();
    io?.close();
    httpServer?.close();
    await market?.orders.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: [...posted] } } });
    await market?.cleanup();
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  const payload = (headline = HEADLINE) => ({ requestId: randomUUID(), headline });
  const remember = (result: Awaited<ReturnType<typeof send>>) => {
    if (result.ok && "item" in result) posted.add(result.item.id);
    return result;
  };

  it("logs in with the right passphrase", async () => {
    const { token: issued } = await login(url, "Org", PASSPHRASE);
    expect(verifyToken(issued, SECRET).role).toBe("admin");
  });

  it("throws the server's message for a wrong passphrase", async () => {
    await expect(login(url, "Org", "not the passphrase")).rejects.toThrow("Wrong name or passphrase.");
  });

  it("says so when the server cannot be reached", async () => {
    await expect(login("http://localhost:1", "Org", PASSPHRASE)).rejects.toThrow("Could not reach the server");
  });

  it("returns the posted item", async () => {
    const result = remember(await send(url, token, "admin:news", payload(), FAST));
    expect(result).toEqual({ ok: true, item: expect.objectContaining({ type: "news", headline: HEADLINE }) });
  });

  it("returns the server's refusal as a result", async () => {
    const result = await send(url, token, "admin:rumour", { requestId: randomUUID(), headline: "   " }, FAST);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("headline") });
  });

  it("resends the same request id after a lost answer and posts once", async () => {
    const request = payload("organizer-client-test lost answer");
    requestIds.length = 0;
    seen.length = 0;
    dropAnswers = 1;
    const result = remember(await send(url, token, "admin:news", request, FAST));

    expect(requestIds).toEqual([request.requestId, request.requestId]);
    expect(result).toEqual({ ok: true, item: expect.objectContaining({ headline: request.headline }) });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.filter((item) => item.headline === request.headline)).toHaveLength(1);
  });

  it("throws after three silent attempts, all with the same request id", async () => {
    const request = payload("organizer-client-test silent");
    requestIds.length = 0;
    dropAnswers = 3;
    await expect(send(url, token, "admin:news", request, FAST)).rejects.toThrow(
      "Unknown. Check the feed before trying again.",
    );
    expect(requestIds).toEqual([request.requestId, request.requestId, request.requestId]);
    // The server did act, so a later resend is answered with the original, not posted again.
    seen.length = 0;
    const again = remember(await send(url, token, "admin:news", request, FAST));
    expect(again).toMatchObject({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen).toHaveLength(0);
  });

  it("throws the server's refusal when the token is not accepted", async () => {
    await expect(send(url, "not a token", "admin:news", payload(), FAST)).rejects.toThrow("Log in again");
  });

  describe("tools", () => {
    let printed: string[];
    const env = { ...process.env };

    beforeAll(() => {
      Object.assign(process.env, { SERVER_URL: url, ORGANIZER_NAME: "Org", ORGANIZER_PASSPHRASE: PASSPHRASE });
    });
    afterAll(() => {
      for (const key of ["SERVER_URL", "ORGANIZER_NAME", "ORGANIZER_PASSPHRASE"]) {
        if (env[key] === undefined) delete process.env[key];
        else process.env[key] = env[key];
      }
    });

    /** Runs a tool with `answers` typed at its prompts; returns what it printed and what it sent. */
    async function run(tool: () => Promise<void>, { yes = true, typed = "", drop = 0 } = {}) {
      vi.mocked(confirm).mockResolvedValue(yes);
      vi.mocked(ask).mockResolvedValue(typed);
      printed = [];
      const log = vi.spyOn(console, "log").mockImplementation((line: string) => void printed.push(line));
      packets.length = 0;
      dropAnswers = drop;
      try {
        await tool();
      } finally {
        log.mockRestore();
        dropAnswers = 0;
      }
      return { printed, sent: [...packets] };
    }

    it("margin:set on shows what it will do, asks, and sends one request id, reused on a retry", async () => {
      const { printed, sent } = await run(() => setMargin(["on"]), { drop: 1 });

      expect(printed).toEqual([
        "Margin trading: ON — teams may borrow up to ₹1,00,000 and short up to ₹50,000.",
        "Margin trading is on.",
      ]);
      expect(sent).toEqual([1, 2].map(() => ({ event: "admin:margin", payload: { requestId: sent[0]!.payload.requestId, on: true } })));
      expect(bank.marginOn).toBe(true);

      await run(() => setMargin(["off"]));
      expect(bank.marginOn).toBe(false);
    });

    it("margin:set sends nothing when not confirmed", async () => {
      await expect(run(() => setMargin(["on"]), { yes: false })).rejects.toThrow("Not sent.");
      expect(packets).toEqual([]);
      expect(bank.marginOn).toBe(false);
    });

    it("a wrong on|off word prints the usage and exits non-zero, sending nothing", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      await run(() => runTool(() => setMargin(["maybe"])));

      expect(errors).toHaveBeenCalledWith("Usage: pnpm margin:set on|off");
      expect(process.exitCode).toBe(1);
      expect(packets).toEqual([]);
      process.exitCode = 0;
      errors.mockRestore();
    });

    it("market:halt and market:resume send what they show, for one company and for all", async () => {
      const stockId = market!.stockId;
      const halt = await run(() => haltMarket(["test", "5"]));
      expect(halt.printed).toEqual(["Halt TEST (Test stock) for 5 minutes.", "Halted TEST (Test stock) for 5 minutes."]);
      expect(halt.sent).toEqual([{ event: "admin:halt", payload: { requestId: expect.any(String), action: "halt", stockId, minutes: 5 } }]);

      const resume = await run(() => resumeMarket(["TEST"]));
      expect(resume.printed).toEqual(["Resume TEST (Test stock).", "Resumed TEST (Test stock)."]);
      expect(resume.sent).toEqual([{ event: "admin:halt", payload: { requestId: expect.any(String), action: "resume", stockId } }]);

      const all = await run(() => haltMarket(["all"]), { drop: 1 });
      expect(all.printed).toEqual(["Halt all companies until resumed.", "Halted all companies until resumed."]);
      expect(all.sent.map((packet) => packet.payload)).toEqual([1, 2].map(() => ({ requestId: all.sent[0]!.payload.requestId, action: "halt" })));

      expect((await run(() => resumeMarket(["all"]))).printed).toEqual(["Resume all companies.", "Resumed all companies."]);
      expect(halts.snapshot().halts).toEqual([]);
    });

    it.each([
      [["XYZ"], 'No company has the symbol "XYZ".'],
      [[], "Usage: pnpm market:halt <SYM|all> [minutes]"],
      [["TEST", "1.5"], "Usage: pnpm market:halt <SYM|all> [minutes]"],
      [["TEST", "0"], "Usage: pnpm market:halt <SYM|all> [minutes]"],
      [["TEST", "181"], "Usage: pnpm market:halt <SYM|all> [minutes]"],
    ])("market:halt %j refuses before sending anything", async (args, message) => {
      await expect(run(() => haltMarket(args))).rejects.toThrow(message);
      expect(packets).toEqual([]);
    });

    it("market:resume refuses an unknown symbol or a missing one before sending anything", async () => {
      await expect(run(() => resumeMarket(["XYZ"]))).rejects.toThrow('No company has the symbol "XYZ".');
      await expect(run(() => resumeMarket([]))).rejects.toThrow("Usage: pnpm market:resume <SYM|all>");
      expect(packets).toEqual([]);
    });

    it("bots:set off shows what it will do, asks, and sends one request id, reused on a retry; on turns them back on", async () => {
      const { printed, sent } = await run(() => setBots(["off"]), { drop: 1 });

      expect(printed).toEqual([
        "Market bots: OFF — both stop trading and their waiting orders are cancelled.",
        "The market bots are off.",
      ]);
      expect(sent).toEqual([1, 2].map(() => ({ event: "admin:bots", payload: { requestId: sent[0]!.payload.requestId, on: false } })));
      expect(bots.on).toBe(false);

      expect((await run(() => setBots(["on"]))).printed).toEqual([
        "Market bots: ON — both trade again through the same order path as teams.",
        "The market bots are on.",
      ]);
      expect(bots.on).toBe(true);
    });

    it("bots:set refuses a wrong word, and sends nothing when not confirmed", async () => {
      await expect(run(() => setBots(["maybe"]))).rejects.toThrow("Usage: pnpm bots:set on|off");
      await expect(run(() => setBots(["off", "now"]))).rejects.toThrow("Usage: pnpm bots:set on|off");
      await expect(run(() => setBots(["off"]), { yes: false })).rejects.toThrow("Not sent.");
      expect(packets).toEqual([]);
      expect(bots.on).toBe(true);
    });

    it("break:start and break:end show what they will do, ask, and send one request id, reused on a retry", async () => {
      const { printed, sent } = await run(() => setBreak(true, []), { drop: 1 });

      expect(printed).toEqual([
        "Start a market break: every new order is refused, from teams, bots and margin calls. Cancels, loans and repayments still work.",
        "The market is on a break.",
      ]);
      expect(sent).toEqual([1, 2].map(() => ({ event: "admin:break", payload: { requestId: sent[0]!.payload.requestId, on: true } })));
      expect(groups.onBreak).toBe(true);

      expect((await run(() => setBreak(false, []))).printed).toEqual([
        "End the market break: orders are accepted again. Halts stay as they are.",
        "The break has ended.",
      ]);
      expect(groups.onBreak).toBe(false);
    });

    it("break:start refuses arguments, sends nothing when not confirmed, and prints the server's refusal", async () => {
      await expect(run(() => setBreak(true, ["now"]))).rejects.toThrow("Usage: pnpm break:start");
      await expect(run(() => setBreak(false, ["now"]))).rejects.toThrow("Usage: pnpm break:end");
      await expect(run(() => setBreak(true, []), { yes: false })).rejects.toThrow("Not sent.");
      expect(packets).toEqual([]);
      await expect(run(() => setBreak(false, []))).rejects.toThrow("The market is not on a break.");
    });

    it("team:split shows what it will do, asks, sends the name with one request id reused on a retry, and prints the refusal", async () => {
      await expect(run(() => splitTeam([]))).rejects.toThrow('Usage: pnpm team:split "<team name>"');
      await expect(run(() => splitTeam(["Alpha", "Bravo"]))).rejects.toThrow('Usage: pnpm team:split "<team name>"');
      await expect(run(() => splitTeam(["Alpha"]), { yes: false })).rejects.toThrow("Not sent.");
      expect(packets).toEqual([]);

      let sent: { event: string; payload: Record<string, unknown> }[] = [];
      await expect(
        run(async () => {
          try {
            await splitTeam(["Alpha"]);
          } finally {
            sent = [...packets];
          }
        }, { drop: 1 }),
      ).rejects.toThrow("Teams can split only during a market break.");
      expect(printed).toEqual([
        "Split the group Alpha is in: its open orders are cancelled and each member gets back its share of the group's cash, shares and debt. Only during a break.",
      ]);
      expect(sent).toEqual([1, 2].map(() => ({ event: "admin:split", payload: { requestId: sent[0]!.payload.requestId, teamName: "Alpha" } })));
    });

    it("the round commands drive the clock, skip, override and close each needing its typed word", async () => {
      for (const [tool, word] of [
        [() => skipStep([]), "SKIP"],
        [() => closeRound([]), "CLOSE"],
        [() => overrideFeature(["loans", "on"]), "OVERRIDE"],
      ] as const) {
        await expect(run(tool, { typed: word.toLowerCase() })).rejects.toThrow("Not sent.");
        expect(packets).toEqual([]);
      }
      await expect(run(() => roundControl("start", []), { yes: false })).rejects.toThrow("Not sent.");
      expect(round.state().phase).toBe("waiting");

      const started = await run(() => roundControl("start", []));
      expect(started.printed.at(-1)).toBe("The round has started.");
      expect(started.sent).toEqual([{ event: "round:start", payload: { requestId: expect.any(String) } }]);

      expect((await run(() => roundControl("pause", []))).printed.at(-1)).toBe("The round is paused.");
      expect((await run(() => extendStep(["2"]))).printed.at(-1)).toBe("The step is 2 minutes longer.");
      expect((await run(() => roundControl("resume", []))).printed.at(-1)).toBe("The round has resumed.");

      const override = await run(() => overrideFeature(["loans", "on"]), { typed: "OVERRIDE" });
      expect(override.sent[0]!.payload).toMatchObject({ feature: "loans", on: true, word: "OVERRIDE" });
      expect(round.state().unlocked).toEqual(["loans"]);

      const skipped = await run(() => skipStep([]), { typed: "SKIP" });
      expect(skipped.printed.at(-1)).toBe("Skipped to Session 1, break 1.");
      expect(skipped.sent[0]).toMatchObject({ event: "round:skip", payload: { word: "SKIP" } });

      const closed = await run(() => closeRound([]), { typed: "CLOSE" });
      expect(closed.printed.at(-1)).toBe("The market has closed.");
      expect(round.state().phase).toBe("ended");
      await expect(run(() => roundControl("pause", []))).rejects.toThrow("The round is not running.");
    });

    it("the round commands refuse bad arguments before sending anything", async () => {
      await expect(run(() => roundControl("resume", ["now"]))).rejects.toThrow("Usage: pnpm round:resume");
      await expect(run(() => skipStep(["2"]))).rejects.toThrow("Usage: pnpm round:skip");
      await expect(run(() => closeRound(["now"]))).rejects.toThrow("Usage: pnpm round:close");
      await expect(run(() => extendStep([]))).rejects.toThrow("Usage: pnpm round:extend <minutes>");
      await expect(run(() => extendStep(["-1"]))).rejects.toThrow("Usage: pnpm round:extend <minutes>");
      await expect(run(() => overrideFeature(["news", "on"]))).rejects.toThrow("Usage: pnpm round:override");
      await expect(run(() => overrideFeature(["loans", "maybe"]))).rejects.toThrow("Usage: pnpm round:override");
      expect(packets).toEqual([]);
    });

    it("dividend:pay shows the charge to shorts with one rupee sign, and pays nothing unless the symbol is typed", async () => {
      const alice = market!.ids.alice!;
      const before = market!.entities.get(alice);
      market!.entities.commit([{ ...before, holdings: { [market!.stockId]: -5 } }]);
      try {
        await expect(run(() => payDividend(["TEST", "2"]), { typed: "no" })).rejects.toThrow("Not sent.");
        expect(printed).toContain("Shorts:     1, charged ₹10.00");
        expect(packets.map((packet) => packet.payload.preview)).toEqual([true]);
      } finally {
        market!.entities.commit([before]);
      }
    });

    it("bank:interest previews, then charges only once INTEREST is typed, with one request id throughout", async () => {
      const alice = market!.ids.alice!;
      market!.entities.commit([{ ...market!.entities.get(alice), debt: 100 }]);

      await expect(run(() => chargeInterest([]), { typed: "yes" })).rejects.toThrow("Not sent.");
      expect(printed).toContain("Debtors: 1, interest ₹2.00 (2%)");
      expect(packets.map((packet) => packet.payload.preview)).toEqual([true]);
      expect(market!.entities.get(alice).debt).toBe(100);

      const { printed: shown, sent } = await run(() => chargeInterest([]), { typed: "INTEREST", drop: 1 });
      expect(shown).toEqual(["Debtors: 1, interest ₹2.00 (2%)", "This adds to each team's debt and cannot be undone.", "Charged ₹2.00 interest (2%) to 1 team in debt."]);
      const { requestId } = sent[0]!.payload;
      // The preview's answer was lost and resent; the charge reuses the same id.
      expect(sent.map((packet) => packet.payload)).toEqual([{ requestId, preview: true }, { requestId, preview: true }, { requestId }]);
      expect(market!.entities.get(alice).debt).toBe(102);
      await expect(run(() => chargeInterest(["now"]))).rejects.toThrow("Usage: pnpm bank:interest");
    });
  });
});
