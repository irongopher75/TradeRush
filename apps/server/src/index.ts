import { randomUUID } from "node:crypto";
import { createApp } from "./api/app.js";
import { createStartingServer } from "./startingServer.js";
import { env } from "./config/env.js";
import * as entityRepo from "./db/repositories/entityRepo.js";
import { prisma } from "./db/client.js";
import * as marketRepo from "./db/repositories/marketRepo.js";
import * as feedRepo from "./db/repositories/feedRepo.js";
import * as groupRepo from "./db/repositories/groupRepo.js";
import * as saveWrite from "./db/repositories/saveWrite.js";
import * as stockRepo from "./db/repositories/stockRepo.js";
import { acquireServerLock } from "./db/serverLock.js";
import { ROUND_BLOCK_MS, ROUND_BLOCKS, ROUND_BREAK_MS, ROUND_INTERMISSION_MS, ROUND_SESSIONS } from "@trade-rush/shared";
import { BOT_TICK_MS, TRADE_HISTORY_LIMIT } from "./config/constants.js";
import * as tradeRepo from "./db/repositories/tradeRepo.js";
import { broadcastFeedItem, broadcastGroups, broadcastMarketStatus, broadcastPortfolios, broadcastRound } from "./realtime/broadcast.js";
import { SuspensionService } from "./services/suspensionService.js";
import { RegistrationService } from "./services/registrationService.js";
import { AuthService, verifyToken } from "./services/authService.js";
import { BankService } from "./services/bankService.js";
import { buyRoom } from "./domain/regulator/floatCap.js";
import { BotService } from "./services/botService.js";
import { EntityService } from "./services/entityService.js";
import { FeedService, REMEMBERED_REQUESTS } from "./services/feedService.js";
import { GroupService } from "./services/groupService.js";
import { HaltService } from "./services/haltService.js";
import { MarginCallService } from "./services/marginCallService.js";
import { createMarks } from "./services/marks.js";
import { MarketService } from "./services/marketService.js";
import { OrderService } from "./services/orderService.js";
import { OrganizerStateService } from "./services/organizerStateService.js";
import { RequestMemory } from "./services/requestMemory.js";
import { RestartService } from "./services/restartService.js";
import * as restartRepo from "./db/repositories/restartRepo.js";
import { roundLedger } from "./services/roundLedger.js";
import { RoundService, type RoundGates } from "./services/roundService.js";
import { WriteQueue } from "./services/writeQueue.js";
import { createSocketServer } from "./ws/index.js";
import { roleRoom } from "./ws/rooms.js";

/**
 * How long a normal stop waits for unsaved writes before giving up on them. The host must allow
 * longer between its stop signal and a forced kill: at least 25s (Fly `kill_timeout`, Railway
 * `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`; see README).
 */
const SHUTDOWN_DRAIN_MS = 20_000;

async function bootstrap(): Promise<void> {
  // Before anything is read: a server still stopping may have writes left to save, and two
  // servers taking orders against one database would each overwrite the other's ledger.
  let unsaved = () => 0;
  // Listening first, so a host that waits for the port can stop the old server, which frees the lock.
  const { httpServer, serve, listening } = createStartingServer(env.port);
  await listening;
  console.log(`server listening on :${env.port}, waiting for the database`);
  const lock = await acquireServerLock({
    // Another server has loaded the database and is taking orders. Saving more here would
    // overwrite its ledger, so this one stops at once.
    onLost: () => {
      console.error(`Exiting at once: another server took over, ${unsaved()} writes not saved.`);
      process.exit(1);
    },
  });

  // The round's locks. The round is built once everything it switches exists; no request arrives before then.
  const gates: RoundGates = { check: (feature) => round.gates.check(feature) };
  const entities = new EntityService(gates);
  const market = new MarketService(marketRepo.readTradingOpen, marketRepo.openTrading);
  // One queue for orders, cancels and feed items, so they are saved in the order they happened.
  const writes = new WriteQueue(saveWrite.save, saveWrite.batch);
  const companies = await stockRepo.findAll();
  const openingPrice = new Map(companies.map((company) => [company.id, company.openingPrice]));
  // The last trade, for the ticker, the breaker and the bots. Wealth and risk read the mark: one trade cannot set it.
  const priceOf = (stockId: string) => orders.recentTrades(stockId).at(-1)?.price ?? openingPrice.get(stockId) ?? 0;
  const markOf = createMarks({
    openingPrice: (stockId) => openingPrice.get(stockId) ?? 0,
    recentTrades: (stockId) => orders.recentTrades(stockId),
    isClosed: () => round.state().phase === "ended",
  });
  // The bank reads prices, resting orders, calls and bots from `orders`, `calls` and `bots` only once all are built.
  const bank: BankService = new BankService({
    entities,
    writes,
    priceOf: markOf,
    resting: () => orders.resting(),
    isBot: (entityId) => bots.isBot(entityId),
    inCall: (entityId) => calls.inCall(entityId),
    // A group's loan and short limits are multiplied by its members.
    members: (entityId) => groups.memberCount(entityId),
    requests: new RequestMemory(),
    gates,
    isClosed: () => round.state().phase === "ended",
  });
  // `halts` and `groups` are built once the books and the feed are loaded; no order is taken before then.
  const orders: OrderService = new OrderService(entities, () => market.isOpen, writes, {
    // A round that is not running refuses every new order first, then a break, then a halt its stock.
    assertTradable: (stockId) => {
      round.assertTradable();
      groups.assertTradable();
      halts.assertTradable(stockId);
    },
    shortPolicy: (entityId) => bank.shortPolicy(entityId),
    risk: (entity, resting) => bank.risk(entity, resting),
    priceBand: (stockId) => halts.priceBand(stockId),
    buyRoom: (entityId, stockId, resting) => buyRoom(entities.get(entityId), entities.all(), stockId, resting),
  });
  unsaved = () => writes.size;
  const calls = new MarginCallService({ orders, entities, writes, priceOf: markOf });
  // Only a trade moves a price, so only a trade can start a call. An order that traded nothing must
  // not: a forced order that finds no one would otherwise schedule the next check forever.
  orders.onExecuted(({ trades }) => {
    if (trades.length > 0) calls.schedule();
  });

  for (const entity of await entityRepo.loadAll()) {
    entities.hydrate(entity);
  }
  for (const stockId of await stockRepo.findAllIds()) {
    await orders.rehydrate(stockId);
  }
  await market.refresh();
  const feed = new FeedService({
    writes,
    entities,
    companies,
    lastPrice: (stockId) => orders.recentTrades(stockId).at(-1)?.price,
    isTradingOpen: () => market.isOpen,
    resting: () => orders.resting(),
    gates,
  });
  // Enough rows to remember the latest requests, of which the latest items are kept.
  feed.load(await feedRepo.findRecent(REMEMBERED_REQUESTS));
  // A retried interest request is answered, not charged again, also after a restart.
  // The organizer's latest switch, as it was before the restart.
  bank.restoreMargin(await feedRepo.findLatest("margin_switch"));
  bank.loadInterest(await feedRepo.findAnswers("interest", REMEMBERED_REQUESTS));
  // Each window continues from the trades loaded above; a halt does not survive a restart.
  const halts = new HaltService({
    companies,
    priceOf,
    recentTrades: (stockId) => orders.recentTrades(stockId),
    feed,
    writes,
    requests: new RequestMemory(),
  });
  // A break outlasts a restart; a halt does not.
  const groups: GroupService = new GroupService({
    feed,
    writes,
    requests: new RequestMemory(),
    isTradingOpen: () => market.isOpen,
    entities,
    orders,
    priceOf: markOf,
    inCall: (entityId) => calls.inCall(entityId),
    findTeam: groupRepo.findTeam,
    isClosed: () => round.state().phase === "ended",
    gates,
    isSuspended: (id) => suspensions.isSuspended(id),
  });
  groups.restoreBreak(await feedRepo.findLatest("break"));
  groups.loadTeams(await groupRepo.findTeams());
  // Membership, before any socket is served: the ledgers themselves were loaded above.
  groups.replay(await groupRepo.findGroupEvents());
  // The halt starts once the breaching order is complete: listeners run after it.
  orders.onExecuted((result) => halts.recordTrades(result));
  // Likewise a resent loan or repayment is answered, not applied again.
  for (const type of ["loan", "repay"] as const) {
    bank.loadLoans(type, await feedRepo.findAnswers(type, REMEMBERED_REQUESTS));
  }

  // Bot rows loaded above are the bots: none is created again after a restart.
  const bots: BotService = new BotService({
    orders,
    entities,
    feed,
    companies,
    priceOf,
    writes,
    requests: new RequestMemory(),
    changed: () => organizer.markDirty(),
  });
  bots.restore((await feedRepo.findLatest("bots_switch"))?.on !== false);

  // Replayed before anyone can log in, so a restart never lets a suspended team back.
  const suspensions = new SuspensionService({
    writes,
    requests: new RequestMemory(),
    orders,
    teams: () => groups.roster().teams,
    ledgerOf: (id) => groups.ledgerOf(id),
  });
  suspensions.replay(await feedRepo.findSuspensions());
  const registration = new RegistrationService({ writes, requests: new RequestMemory(), isMarketOpen: () => market.isOpen });
  registration.restore(await feedRepo.findLatest("registration_switch"));

  const auth = new AuthService({
    entities,
    isSuspended: (entityId) => suspensions.isSuspended(entityId),
    secret: env.jwtSecret,
    // Read from the database, so registration closes the moment the market is opened.
    isRegistrationOpen: async () => !(await marketRepo.readTradingOpen()),
    isRegistrationPaused: () => registration.isPaused,
    listCompanies: stockRepo.findAll,
    onRegistered: (team) => {
      groups.loadTeams([team]);
      organizer.markDirty();
    },
  });
  // Pushed to organizer sockets only, after any change and at most once a second.
  const organizer = new OrganizerStateService({
    isOpen: () => market.isOpen,
    onBreak: () => groups.onBreak,
    marginOn: () => bank.marginOn,
    botsOn: () => bots.on,
    bots: () => bots.snapshot(),
    registrationOpen: () => registration.isOpen,
    unsaved: () => writes.size,
    round: () => round.state(),
    result: () => round.result,
    halts: () => halts.snapshot(),
    roster: () => groups.roster(),
    // A ledger this server does not hold is skipped, not an error.
    ledger: (id) => entities.all().find((entity) => entity.id === id),
    priceOf: markOf,
    inCall: (id) => calls.inCall(id),
    suspended: (id) => suspensions.isSuspended(id),
    push: (state) => io.to(roleRoom("admin")).emit("admin:state", state),
  });
  const shared = {
    verifyToken: (token: string) => verifyToken(token, env.jwtSecret),
    corsOrigin: env.corsOrigin,
  };

  // The points a restart returns to. `io` and `round` are built below; no restart is asked for before then.
  const restarts = new RestartService({
    entities,
    orders,
    groups,
    writes,
    stockIds: companies.map((company) => company.id),
    isSuspended: (id) => suspensions.isSuspended(id),
    forget: () => {
      halts.reset();
      calls.reset();
      bots.reset();
    },
    changed: (epoch) => {
      broadcastGroups(io, { orders, calls, groups });
      // Not the organizer: the console follows its own snapshot and should not reload.
      io.except(roleRoom("admin")).emit("market:epoch", epoch);
      organizer.markDirty();
    },
  });
  restarts.load(await restartRepo.findHistory());

  const round: RoundService = new RoundService({
    restarts,
    config: { sessions: ROUND_SESSIONS, blocks: ROUND_BLOCKS, blockMs: ROUND_BLOCK_MS, breakMs: ROUND_BREAK_MS, intermissionMs: ROUND_INTERMISSION_MS },
    now: Date.now,
    groups: {
      // The same screens an organizer's break reaches: every feed, every team's group state.
      applyBreak: (on) => {
        const item = groups.applyBreak(on);
        if (!item) return;
        broadcastFeedItem(io, item);
        broadcastGroups(io, { orders, calls, groups });
      },
    },
    bank: {
      setMarginOn: (on) => {
        bank.setMarginOn(on);
        broadcastPortfolios(io, orders, groups);
      },
    },
    // Switched on once through the organizer's own path, so the saved switch and the console agree.
    bots: { setOn: (on) => void bots.setOn({ requestId: randomUUID(), on }) },
    isTradingOpen: () => market.isOpen,
    ledger: roundLedger(writes),
    requests: new RequestMemory(),
    announce: (text) => broadcastFeedItem(io, feed.announce(text)),
    standings: () => organizer.snapshot().teams,
    onChange: () => {
      broadcastRound(io, round.state());
      organizer.markDirty();
    },
    overrideEnabled: env.roundOverrideEnabled,
    timeScale: env.roundTimeScale,
  });

  // The port has been open since the start; from here the API answers. A socket that connects before the
  // round is loaded is sent the round again when it is (`round.hydrate` announces it).
  serve(
    createApp({
      ...shared,
      auth,
      listCompanies: stockRepo.findAll,
      listTrades: (stockId) => tradeRepo.findRecent(stockId, TRADE_HISTORY_LIMIT),
    }),
  );
  const io = createSocketServer(httpServer, { ...shared, orders, feed, bank, calls, halts, bots, groups, suspensions, registration, market, organizer, round, restarts });
  // Always paused after a restart, with the elapsed time kept; before anyone can connect.
  await round.hydrate();

  // The bots' rows are created (once, awaited) before they tick; a failed creation is tried again.
  let stopBots: () => void = () => undefined;
  let botsRetry: NodeJS.Timeout | undefined;
  let botsStopped = false;
  const startBots = (): void => {
    bots
      .ensureCreated()
      .then((notice) => {
        if (botsStopped) return;
        // What the market opened with, bots included and before they trade.
        if (round.state().phase === "waiting") restarts.capture(0);
        if (notice) broadcastFeedItem(io, notice);
        stopBots = bots.start();
      })
      .catch((error: unknown) => {
        console.error("Creating the market bots failed, trying again:", error);
        if (!botsStopped) botsRetry = setTimeout(startBots, BOT_TICK_MS);
      });
  };
  // Once, whether the console (admin:open) or the terminal command opened it.
  const stopWatching = market.watch(() => {
    broadcastMarketStatus(io, true);
    console.log("market open");
    startBots();
    organizer.markDirty();
  });
  if (market.isOpen) startBots();

  // Booted: every ledger is loaded, so the first check sees each team as saved.
  const stopCalls = calls.start();

  console.log("server ready");

  // Orders are confirmed before they are saved, so a normal stop saves what is still waiting.
  let stopping = false;
  const stop = async (reason: string, failed = false) => {
    if (stopping) return;
    stopping = true;
    console.log(`${reason}: taking no more orders, saving ${writes.size} writes.`);
    stopWatching();
    // No forced order may be placed after this: each would be a write the drain below might miss.
    stopCalls();
    halts.stop();
    organizer.stop();
    round.stop();
    // No bot order either.
    botsStopped = true;
    clearTimeout(botsRetry);
    stopBots();
    // Disconnects every client and closes the HTTP server, so no order can arrive after this.
    io.close().catch((error: unknown) => console.error("Closing connections failed:", error));
    const lost = await writes.drain(SHUTDOWN_DRAIN_MS);
    if (lost > 0) console.error(`Exiting with ${lost} writes not saved.`);
    // Only now may a waiting server start.
    await lock.release().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(failed || lost > 0 ? 1 : 0);
  };
  // Kept on, so a second Ctrl-C while saving is ignored rather than killing the process.
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  // An error nothing caught would otherwise end the process at once, losing the writes still waiting.
  const crash = (error: unknown) => {
    console.error("Unhandled error:", error);
    void stop("Unhandled error", true);
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
}

bootstrap().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
