import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../db/client.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import { RegistrationService } from "../../services/registrationService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, createMarket, groupsFor, haltsFor, NETWORK_TIMEOUT_MS, noOrderLimit } from "../fixtures.js";

type Ack = { ok: boolean; error?: string; done?: string };

const SECRET = "test-secret";

describe("pausing registration over the socket", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let registration: RegistrationService;
  const state = { marketOpen: false };
  let port: number;
  const sockets: ClientSocket[] = [];

  beforeAll(async () => {
    market = await createMarket([{ name: "alice", cash: 100_000, shares: 0 }]);
    registration = new RegistrationService({ writes: market.writes, requests: new RequestMemory(), isMarketOpen: () => state.marketOpen });
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      orderLimiter: noOrderLimit(),
      orders: market.orders,
      feed: new FeedService({
        writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
        isTradingOpen: () => true, resting: () => [],
      }),
      bank: bankFor(market),
      calls: callsFor(market),
      halts: haltsFor(market),
      groups: groupsFor(market),
      registration,
      market: { isOpen: true },
      verifyToken: (token) => verifyToken(token, SECRET),
      corsOrigin: "*",
    });
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    port = (httpServer.address() as { port: number }).port;
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    sockets.forEach((socket) => socket.disconnect());
    io?.close();
    httpServer?.close();
    await market?.writes.flush();
    await prisma.eventLog.deleteMany({ where: { type: "registration_switch" } });
    await market?.cleanup();
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  const connect = (token: string): ClientSocket => {
    const socket = ioClient(`http://localhost:${port}`, { auth: { token }, forceNew: true, reconnection: false });
    sockets.push(socket);
    return socket;
  };
  async function organizer(): Promise<ClientSocket> {
    const socket = connect(signToken({ role: "admin", teamName: "Org" }, SECRET));
    await new Promise<void>((resolve) => socket.once("feed:recent", () => resolve()));
    return socket;
  }
  const send = (socket: ClientSocket, event: string, payload: unknown): Promise<Ack> =>
    socket.timeout(10000).emitWithAck(event, payload);

  it("pauses and resumes for an organizer, and answers a repeated request once", async () => {
    const org = await organizer();
    const request = { requestId: randomUUID(), open: false };

    expect(await send(org, "admin:registration", request)).toEqual({ ok: true, done: "Registration is paused." });
    expect(registration.isPaused).toBe(true);
    expect(await send(org, "admin:registration", request)).toEqual({ ok: true, done: "Registration is paused." });
    expect(await send(org, "admin:registration", { requestId: randomUUID(), open: true })).toEqual({
      ok: true,
      done: "Registration is open again.",
    });
    expect(registration.isOpen).toBe(true);
  });

  it("answers a bad payload and a request after the market opened in words", async () => {
    const org = await organizer();

    expect(await send(org, "admin:registration", { requestId: randomUUID(), open: "yes" })).toEqual({
      ok: false,
      error: "Say whether registration is open or paused.",
    });
    state.marketOpen = true;
    expect(await send(org, "admin:registration", { requestId: randomUUID(), open: false })).toMatchObject({
      ok: false,
      error: expect.stringContaining("closed for good"),
    });
    state.marketOpen = false;
  });

  it("gives a participant no answer at all", async () => {
    const team = connect(signToken({ entityId: market!.ids.alice!, role: "participant", teamName: "Alice" }, SECRET));
    await new Promise<void>((resolve) => team.once("portfolio:update", () => resolve()));

    await expect(send(team, "admin:registration", { requestId: randomUUID(), open: false })).rejects.toThrow();
    expect(registration.isPaused).toBe(false);
  });
});
