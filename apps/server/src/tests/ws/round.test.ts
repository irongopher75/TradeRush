import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import {
  BACK_WORD,
  CLOSE_WORD,
  RESTART_WORD,
  END_SESSION_WORD,
  HARD_STOP_WORD,
  CLOSED_MESSAGE,
  ORGANIZER_STATE_MS,
  OVERRIDE_WORD,
  SKIP_WORD,
  type AdminResult,
  type OrganizerState,
  type RoundBroadcast,
} from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import { broadcastRound } from "../../realtime/broadcast.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import { GroupService } from "../../services/groupService.js";
import type { HaltService } from "../../services/haltService.js";
import { OrganizerStateService } from "../../services/organizerStateService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { RoundService, type SavedRound } from "../../services/roundService.js";
import { roleRoom } from "../../ws/rooms.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, createMarket, haltsFor, NETWORK_TIMEOUT_MS, noOrderLimit } from "../fixtures.js";

const SECRET = "test-secret";
const MIN = 60_000;
const participantToken = (entityId: string) => signToken({ entityId, role: "participant", teamName: "Test team" }, SECRET);
const adminToken = () => signToken({ role: "admin", teamName: "Org" }, SECRET);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const BROADCAST_KEYS = ["label", "phase", "remainingMs", "session", "unlocked"];

describe("round controls over the live connection", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let port: number;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let organizer: OrganizerStateService;
  let round: RoundService;
  let groups: GroupService;
  let halts: HaltService;
  // The market's open flag and the round's switches, in memory: tests never write MarketState.
  const flag = { open: false };
  const breaks: boolean[] = [];
  const bots: boolean[] = [];
  const announced: string[] = [];
  const saved: SavedRound[] = [];
  const roundDeps = { overrideEnabled: false };
  const sockets: ClientSocket[] = [];
  const posted = new Set<string>();

  beforeAll(async () => {
    market = await createMarket(
      [
        { name: "alice", cash: 100_000, shares: 0 },
        { name: "bob", cash: 1000, shares: 100 },
      ],
      () => flag.open,
    );
    const push = market.writes.push.bind(market.writes);
    market.writes.push = (entry, keys) => {
      if ("feed" in entry) posted.add(entry.feed.item.id);
      push(entry, keys);
    };
    const { entities, orders, writes } = market;
    const feed = new FeedService({
      writes, entities, companies: [], lastPrice: () => undefined, isTradingOpen: () => flag.open, resting: () => orders.resting(),
    });
    const bank = bankFor(market);
    const calls = callsFor(market);
    halts = haltsFor(market, feed);
    groups = new GroupService({
      feed,
      writes,
      requests: new RequestMemory(),
      isTradingOpen: () => flag.open,
      entities,
      orders,
      priceOf: () => 100,
      inCall: () => false,
      isClosed: () => round.state().phase === "ended",
    });
    organizer = new OrganizerStateService({
      isOpen: () => flag.open,
      onBreak: () => groups.onBreak,
      marginOn: () => bank.marginOn,
      botsOn: () => bots.at(-1) === true,
      bots: () => [],
      registrationOpen: () => true,
      unsaved: () => 0,
      round: () => round.state(),
      halts: () => halts.snapshot(),
      roster: () => groups.roster(),
      ledger: (id) => entities.all().find((entity) => entity.id === id),
      priceOf: () => 100,
      inCall: () => false,
      push: (state) => io!.to(roleRoom("admin")).emit("admin:state", state),
    });
    round = new RoundService({
      restarts: { capture: () => undefined, restore: () => undefined, forgetAfter: () => undefined },
      config: { sessions: 3, blocks: 3, blockMs: 18 * MIN, breakMs: 3 * MIN, intermissionMs: 12 * MIN },
      now: Date.now,
      groups: { applyBreak: (on) => { breaks.push(on); groups.applyBreak(on); } },
      bank: { setMarginOn: (on) => bank.setMarginOn(on) },
      bots: { setOn: (on) => void bots.push(on) },
      isTradingOpen: () => flag.open,
      ledger: { save: async (event) => void saved.push(event), load: async () => saved.at(-1) ?? null },
      requests: new RequestMemory(),
      announce: (text) => void announced.push(text),
      onChange: () => {
        broadcastRound(io!, round.state());
        organizer.markDirty();
      },
      timeScale: 1,
      get overrideEnabled() {
        return roundDeps.overrideEnabled;
      },
    });
    httpServer = createServer();
    io = createSocketServer(httpServer, { orderLimiter: noOrderLimit(),
      orders, feed, bank, calls, halts, groups, organizer, round,
      market: { get isOpen() { return flag.open; } },
      verifyToken: (token) => verifyToken(token, SECRET),
      corsOrigin: "*",
    });
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    port = (httpServer.address() as { port: number }).port;
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    round?.stop();
    organizer?.stop();
    sockets.forEach((socket) => socket.disconnect());
    io?.close();
    httpServer?.close();
    await market?.orders.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: [...posted] } } });
    await market?.cleanup();
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  /** Connects, recording every event, and waits for the first round state every connecting socket is sent. */
  async function connect(token: string) {
    const socket = ioClient(`http://localhost:${port}`, { auth: { token }, forceNew: true });
    sockets.push(socket);
    const events: { event: string; args: unknown[] }[] = [];
    socket.onAny((event: string, ...args: unknown[]) => events.push({ event, args }));
    await new Promise((resolve) => socket.once("feed:recent", resolve));
    const broadcasts = () => events.filter(({ event }) => event === "round:state").map(({ args }) => args[0] as RoundBroadcast);
    const snapshots = () => events.filter(({ event }) => event === "admin:state").map(({ args }) => args[0] as OrganizerState);
    return { socket, broadcasts, snapshots, count: (name: string) => events.filter(({ event }) => event === name).length };
  }

  type RoundEvent = "round:start" | "round:pause" | "round:resume" | "round:skip" | "round:extend" | "round:override" | "round:close" | "round:endSession" | "round:back" | "round:restart" | "admin:hardStop";
  const send = (socket: ClientSocket, event: RoundEvent, payload: object = {}, requestId = randomUUID()): Promise<AdminResult> =>
    socket.timeout(10_000).emitWithAck(event, { requestId, ...payload } as never);

  it("sends the round to every connecting socket, with nothing of the organizer's detail to a participant", async () => {
    const team = await connect(participantToken(market!.ids.alice!));
    const admin = await connect(adminToken());
    await pause(100);

    const expected = { phase: "waiting", label: "", remainingMs: 0, session: null, unlocked: [] };
    expect(team.broadcasts()).toEqual([expected]);
    expect(admin.broadcasts()).toEqual([expected]);
    expect(Object.keys(team.broadcasts()[0]!).sort()).toEqual(BROADCAST_KEYS);
    expect(admin.snapshots()[0]!.round).toMatchObject({ phase: "waiting", overrideAllowed: false, interestDue: false });
    expect(team.count("admin:state")).toBe(0);
  });

  it("refuses every round event from a participant and changes nothing", async () => {
    flag.open = true;
    const team = await connect(participantToken(market!.ids.bob!));
    const events: [RoundEvent, object][] = [
      ["round:start", {}], ["round:pause", {}], ["round:resume", {}], ["round:skip", { word: SKIP_WORD }],
      ["round:extend", { minutes: 1 }], ["round:override", { feature: "loans", on: true, word: OVERRIDE_WORD }],
      ["round:close", { word: CLOSE_WORD }], ["round:endSession", { word: END_SESSION_WORD }], ["admin:hardStop", { word: HARD_STOP_WORD }],
      ["round:back", { word: BACK_WORD }], ["round:restart", { word: RESTART_WORD, session: 0 }],
    ];
    for (const [event, payload] of events) {
      await expect(team.socket.timeout(300).emitWithAck(event, { requestId: randomUUID(), ...payload } as never)).rejects.toThrow();
    }
    flag.open = false;

    expect(round.state().phase).toBe("waiting");
    expect(bots).toEqual([]);
    expect(saved).toEqual([]);
  });

  it("refuses a start on a closed market, then starts once on an open one and tells every socket", async () => {
    const admin = await connect(adminToken());
    const team = await connect(participantToken(market!.ids.alice!));
    expect(await send(admin.socket, "round:start")).toEqual({ ok: false, error: "Open the market before starting the round." });
    expect(round.state().phase).toBe("waiting");

    flag.open = true;
    const requestId = randomUUID();
    expect(await send(admin.socket, "round:start", {}, requestId)).toEqual({ ok: true, done: "The round has started." });
    // The same request again, as a retry would: answered, not acted on twice.
    expect(await send(admin.socket, "round:start", {}, requestId)).toEqual({ ok: true, done: "The round has started." });
    await pause(ORGANIZER_STATE_MS + 200);

    expect(bots).toEqual([true]);
    expect(announced).toEqual(["Session 1 has begun."]);
    expect(saved.filter(({ phase }) => phase === "running")).toHaveLength(1);
    expect(team.broadcasts().at(-1)).toMatchObject({ phase: "running", label: "Session 1, block 1", session: 1, unlocked: [] });
    expect(admin.broadcasts().at(-1)).toEqual(team.broadcasts().at(-1));
    expect(Object.keys(team.broadcasts().at(-1)!).sort()).toEqual(BROADCAST_KEYS);
    expect(admin.snapshots().at(-1)!.round).toMatchObject({ phase: "running", step: { label: "Session 1, block 1" }, overrideAllowed: false });
    expect(team.count("admin:state")).toBe(0);
    // Gates are live from here: the market is open and in a block.
    expect(groups.onBreak).toBe(false);
  });

  it("pauses, resumes and extends, refusing nonsense", async () => {
    const admin = await connect(adminToken());
    const team = await connect(participantToken(market!.ids.alice!));

    expect(await send(admin.socket, "round:resume")).toEqual({ ok: false, error: "The round is already running." });
    expect(await send(admin.socket, "round:pause")).toEqual({ ok: true, done: "The round is paused." });
    await pause(100);
    expect(team.broadcasts().at(-1)!.phase).toBe("paused");
    const left = round.state().remainingMs;
    await pause(300);
    expect(round.state().remainingMs).toBe(left);

    expect(await send(admin.socket, "round:extend", { minutes: 0 })).toEqual({ ok: false, error: "Say how many minutes to add." });
    expect(await send(admin.socket, "round:extend", { minutes: 2 })).toEqual({ ok: true, done: "The step is 2 minutes longer." });
    expect(round.state().remainingMs).toBe(left + 2 * MIN);
    expect(await send(admin.socket, "round:resume")).toEqual({ ok: true, done: "The round has resumed." });
  });

  it("skips and closes only with the right word, changing nothing on a wrong one", async () => {
    const admin = await connect(adminToken());
    const before = round.state().stepIndex;
    const savedBefore = saved.length;
    const breaksBefore = [...breaks];

    expect(await send(admin.socket, "round:skip", { word: "skip" })).toEqual({ ok: false, error: `Type ${SKIP_WORD} to confirm.` });
    expect(await send(admin.socket, "round:skip")).toEqual({ ok: false, error: `Type ${SKIP_WORD} to confirm.` });
    expect(await send(admin.socket, "round:close", { word: "nope" })).toEqual({ ok: false, error: `Type ${CLOSE_WORD} to confirm.` });
    expect(round.state()).toMatchObject({ phase: "running", stepIndex: before });
    expect(saved).toHaveLength(savedBefore);
    expect(breaks).toEqual(breaksBefore);

    expect(await send(admin.socket, "round:skip", { word: SKIP_WORD })).toEqual({ ok: true, done: "Skipped to Session 1, break 1." });
    expect(round.state().stepIndex).toBe(before + 1);
    expect(groups.onBreak).toBe(true);
    expect(breaks).toEqual([...breaksBefore, true]);
  });

  it("refuses an override without the server switch, and with it needs the word", async () => {
    const admin = await connect(adminToken());
    const override = { feature: "loans", on: true, word: OVERRIDE_WORD };

    expect(await send(admin.socket, "round:override", override)).toEqual({ ok: false, error: "Round override is switched off on this server." });
    expect(round.state().unlocked).toEqual([]);

    roundDeps.overrideEnabled = true;
    expect(await send(admin.socket, "round:override", { ...override, word: "override" })).toEqual({ ok: false, error: `Type ${OVERRIDE_WORD} to confirm.` });
    expect(round.state().unlocked).toEqual([]);
    expect(await send(admin.socket, "round:override", override)).toEqual({ ok: true, done: "Override: loans opened. Margin trading must also be on." });
    expect(round.state().unlocked).toEqual(["loans"]);
    await pause(ORGANIZER_STATE_MS + 200);
    expect(admin.snapshots().at(-1)!.round).toMatchObject({ unlocked: ["loans"], overrideAllowed: true });
    roundDeps.overrideEnabled = false;
  });

  it("gives a reconnecting socket the full round state at once", async () => {
    const first = await connect(participantToken(market!.ids.bob!));
    first.socket.disconnect();

    const again = await connect(participantToken(market!.ids.bob!));
    await pause(100);

    expect(again.broadcasts()).toHaveLength(1);
    expect(again.broadcasts()[0]).toMatchObject({ phase: "running", label: "Session 1, break 1", session: 1, unlocked: ["loans"] });
    expect(Object.keys(again.broadcasts()[0]!).sort()).toEqual(BROADCAST_KEYS);
    expect(again.count("admin:state")).toBe(0);
  });

  it("ends the session early only with the word, then refuses a second time in the intermission", async () => {
    const admin = await connect(adminToken());
    const team = await connect(participantToken(market!.ids.alice!));
    if (round.state().phase === "paused") await send(admin.socket, "round:resume");

    expect(await send(admin.socket, "round:endSession", { word: "end" })).toEqual({ ok: false, error: `Type ${END_SESSION_WORD} to confirm.` });
    expect(round.state().step?.kind).not.toBe("intermission");
    const answer = await send(admin.socket, "round:endSession", { word: END_SESSION_WORD });
    expect(answer).toEqual({ ok: true, done: "Session 1 ended early. Intermission after session 1 has begun." });
    await pause(100);
    expect(team.broadcasts().at(-1)).toMatchObject({ phase: "running", label: "Intermission after session 1", session: 1 });
    expect(groups.onBreak).toBe(true);
    expect(await send(admin.socket, "round:endSession", { word: END_SESSION_WORD })).toEqual({
      ok: false,
      error: "The session has already ended; this is its intermission.",
    });
  });

  it("hard stop halts every company and pauses the clock in one answered request, and a repeat changes nothing", async () => {
    const admin = await connect(adminToken());
    const team = await connect(participantToken(market!.ids.alice!));
    expect(round.state().phase).toBe("running");

    expect(await send(admin.socket, "admin:hardStop", { word: "stop" })).toEqual({ ok: false, error: `Type ${HARD_STOP_WORD} to confirm.` });
    expect(round.state().phase).toBe("running");
    expect(halts.snapshot().halts).toEqual([]);

    const requestId = randomUUID();
    const answer = await send(admin.socket, "admin:hardStop", { word: HARD_STOP_WORD }, requestId);
    expect(answer).toEqual({
      ok: true,
      done: "Halted all companies until resumed. The round clock is paused. Resume trading and the round separately.",
    });
    expect(round.state().phase).toBe("paused");
    expect(halts.snapshot().halts).toHaveLength(1);
    expect(halts.snapshot().halts[0]).toMatchObject({ stockId: market!.stockId, reason: "manual", until: null });
    await pause(100);
    expect(team.broadcasts().at(-1)!.phase).toBe("paused");

    expect(await send(admin.socket, "admin:hardStop", { word: HARD_STOP_WORD }, requestId)).toEqual(answer);
    expect(halts.snapshot().halts).toHaveLength(1);
    // Resuming is deliberate and separate: the clock and the halts each have their own control.
    expect(await send(admin.socket, "round:resume")).toEqual({ ok: true, done: "The round has resumed." });
    expect(halts.snapshot().halts).toHaveLength(1);
  });

  it("hard stop on a stopped clock still halts, and says nothing about the clock", async () => {
    const admin = await connect(adminToken());
    await send(admin.socket, "round:pause");
    const requestId = randomUUID();
    const answer = await send(admin.socket, "admin:hardStop", { word: HARD_STOP_WORD }, requestId);
    expect(answer).toEqual({ ok: true, done: "Halted all companies until resumed. Resume trading and the round separately." });
    expect(round.state().phase).toBe("paused");
    await send(admin.socket, "round:resume");
    // A late retry of that request must not pause the clock started since.
    expect(await send(admin.socket, "admin:hardStop", { word: HARD_STOP_WORD }, requestId)).toEqual(answer);
    expect(round.state().phase).toBe("running");
  });

  it("rings the closing bell, after which the break cannot be ended, end to end", async () => {
    const admin = await connect(adminToken());
    const team = await connect(participantToken(market!.ids.alice!));

    expect(await send(admin.socket, "round:close", { word: CLOSE_WORD })).toEqual({ ok: true, done: CLOSED_MESSAGE });
    await pause(100);
    expect(team.broadcasts().at(-1)).toMatchObject({ phase: "ended", label: "" });
    expect(announced.at(-1)).toBe(CLOSED_MESSAGE);

    expect(await send(admin.socket, "admin:break" as never, { on: false })).toEqual({ ok: false, error: CLOSED_MESSAGE });
    expect(groups.onBreak).toBe(true);
    expect(await send(admin.socket, "round:start")).toEqual({ ok: false, error: "The round has ended." });
  });

  it("goes back and restarts from the console, after the bell too", async () => {
    const admin = await connect(adminToken());
    const team = await connect(participantToken(market!.ids.alice!));
    await pause(100);
    expect(team.count("market:epoch")).toBe(1);

    expect(await send(admin.socket, "round:back", { word: "back" })).toEqual({ ok: false, error: `Type ${BACK_WORD} to confirm.` });
    const cut = round.state().stepIndex;
    expect(await send(admin.socket, "round:back", { word: BACK_WORD })).toMatchObject({ ok: true });
    expect(round.state()).toMatchObject({ phase: "paused", stepIndex: cut });

    expect(await send(admin.socket, "round:restart", { word: RESTART_WORD, session: 1 })).toEqual({
      ok: true,
      done: "Session 1 is restarted and paused. Resume when ready.",
    });
    expect(round.state()).toMatchObject({ phase: "paused", stepIndex: 0 });
    expect(await send(admin.socket, "round:restart", { word: RESTART_WORD, session: 0 })).toMatchObject({ ok: true });
    await pause(100);
    expect(team.broadcasts().at(-1)).toMatchObject({ phase: "waiting", session: null });
  });
});
