import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AiMode, TokenClaims } from "@trade-rush/shared";
import { createApp } from "../../api/app.js";
import { AiRejected, type AiService } from "../../ai/aiService.js";
import { AI_REQUESTS_PER_MINUTE } from "../../ai/routes.js";
import { signToken, verifyToken } from "../../services/authService.js";

const SECRET = "s";
const team = signToken({ entityId: "e1", role: "participant", teamName: "Alpha" }, SECRET);
const admin = signToken({ role: "admin", teamName: "Org" }, SECRET);
const calls: unknown[][] = [];
let mode: AiMode = "off";

const ai = {
  get currentMode() { return mode; },
  status: async (id: string) => (calls.push(["status", id]), { phase: "not_started" }),
  start: async (id: string) => (calls.push(["start", id]), { phase: "active" }),
  ask: async (id: string, name: string, prompt: unknown) => {
    calls.push(["ask", id, name, prompt]);
    if (prompt === "boom") throw new AiRejected(429, "slow down");
    if (prompt === "crash") throw new Error("internal detail");
    return { reply: { content: "ok" } };
  },
  setMode: async (next: AiMode) => { mode = next; return next; },
  usage: async () => ({ mode, round: 1, sessions: 0, tokensUsed: 0, tokenCap: 10 }),
} as unknown as AiService;

let server: Server;
let base = "";
const request = (path: string, init: { method?: string; token?: string; body?: unknown } = {}) =>
  fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
  });

beforeAll(async () => {
  const app = createApp({
    auth: {} as never,
    verifyToken: (token: string): TokenClaims => verifyToken(token, SECRET),
    listCompanies: async () => [],
    listTrades: async () => [],
    corsOrigin: "http://web.test",
    ai,
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("/api/ai", () => {
  it("needs a login", async () => {
    expect((await request("/api/ai/status")).status).toBe(401);
    expect((await request("/api/ai/status", { token: "garbage" })).status).toBe(401);
  });

  it("serves a team under its own entity id", async () => {
    const response = await request("/api/ai/ask", { method: "POST", token: team, body: { prompt: "hi" } });
    expect(response.status).toBe(200);
    expect(calls.at(-1)).toEqual(["ask", "e1", "Alpha", "hi"]);
    await request("/api/ai/start", { method: "POST", token: team });
    expect(calls.at(-1)).toEqual(["start", "e1"]);
  });

  it("passes a refusal's status and message, and hides anything else", async () => {
    const refused = await request("/api/ai/ask", { method: "POST", token: team, body: { prompt: "boom" } });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "slow down" });
    const crashed = await request("/api/ai/ask", { method: "POST", token: team, body: { prompt: "crash" } });
    expect(crashed.status).toBe(500);
    expect(JSON.stringify(await crashed.json())).not.toContain("internal detail");
  });

  it("keeps organizers out of the team routes and teams out of the admin routes", async () => {
    expect((await request("/api/ai/ask", { method: "POST", token: admin, body: { prompt: "x" } })).status).toBe(403);
    expect((await request("/api/ai/admin/usage", { token: team })).status).toBe(403);
    expect((await request("/api/ai/admin/mode", { method: "POST", token: team, body: { mode: "live" } })).status).toBe(403);
  });

  it("limits how often one team may call", async () => {
    const limited = signToken({ entityId: "e-limit", role: "participant", teamName: "Busy" }, SECRET);
    const statuses: number[] = [];
    for (let i = 0; i < AI_REQUESTS_PER_MINUTE + 2; i += 1) statuses.push((await request("/api/ai/status", { token: limited })).status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(AI_REQUESTS_PER_MINUTE);
    expect(statuses.at(-1)).toBe(429);
    // Another team is unaffected.
    expect((await request("/api/ai/status", { token: team })).status).toBe(200);
  });

  it("lets an organizer switch the mode, and refuses an unknown one", async () => {
    const response = await request("/api/ai/admin/mode", { method: "POST", token: admin, body: { mode: "dummy" } });
    expect(response.status).toBe(200);
    expect(mode).toBe("dummy");
    expect((await request("/api/ai/admin/mode", { method: "POST", token: admin, body: { mode: "turbo" } })).status).toBe(400);
    expect((await request("/api/ai/admin/usage", { token: admin })).status).toBe(200);
  });
});
