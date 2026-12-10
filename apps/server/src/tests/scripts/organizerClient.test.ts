import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { Company, FeedItem, Session } from "@trade-rush/shared";
import { createApp } from "../../api/app.js";
import { prisma } from "../../db/client.js";
import * as saveWrite from "../../db/repositories/saveWrite.js";
import { login, send } from "../../scripts/organizerClient.js";
import { AuthError, signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, haltsFor, createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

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
      corsOrigin: "*",
    });
    httpServer = createServer(app);
    io = createSocketServer(httpServer, {
      orders: market.orders,
      feed,
      bank: bankFor(market),
      calls: callsFor(market),
      halts: haltsFor(market),
      market: { isOpen: true },
      verifyToken: (value) => verifyToken(value, SECRET),
      corsOrigin: "*",
    });
    // A packet middleware that swallows the answer, so the client sees a connection that never replies.
    io.on("connection", (socket) => {
      socket.use((packet, next) => {
        const payload = packet[1] as { requestId?: string } | undefined;
        if (payload?.requestId) requestIds.push(payload.requestId);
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
});
