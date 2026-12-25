import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Company, Session } from "@trade-rush/shared";
import { createApp } from "../../api/app.js";
import { AuthError, AuthService, signToken, verifyToken } from "../../services/authService.js";
import { EntityService } from "../../services/entityService.js";

const SECRET = "test-secret";
const ORIGIN = "http://web.test";
const adminSession: Session = { token: "o", teamName: "Org", role: "admin" };
const session: Session = { token: "t", teamName: "Team", role: "participant" };
const company: Company = {
  id: "s1",
  symbol: "NEXO",
  name: "Nexora",
  sector: "Technology",
  risk: "high",
  profile: "Builds cloud software for businesses.",
  openingPrice: 200,
};

/** Real input validation, fake outcomes: a valid name picks the result. No database. */
const validator = new AuthService({
  entities: new EntityService(),
  secret: SECRET,
  isRegistrationOpen: async () => true,
  listCompanies: async () => [],
});
const fail: Record<string, Error> = {
  taken: new AuthError(409, "This name is taken. Enter its PIN to log in, or choose another name."),
  closed: new AuthError(403, "Registration is closed."),
  unseeded: new AuthError(503, "The market is not set up yet."),
  wrong: new AuthError(401, "Wrong team name or PIN."),
  broken: new Error("database said 123456"),
};
async function outcome(teamName: string): Promise<Session> {
  const error = fail[teamName];
  if (error) throw error;
  return session;
}

const trade = { id: "t1", stockId: "s1", buyOrderId: "b", sellOrderId: "s", price: 200, quantity: 1, executedAt: 1 };

describe("HTTP API", () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    const app = createApp({
      auth: {
        register: (r) => outcome(r.teamName),
        login: (r) => outcome(r.teamName),
        organizerLogin: (r) => outcome((r as { name: string }).name).then(() => adminSession),
        nameStatus: async (teamName) =>
          teamName === "Team"
            ? { taken: true, registrationOpen: false }
            : validator.nameStatus(teamName),
      },
      verifyToken: (token) => verifyToken(token, SECRET),
      listCompanies: async () => [company],
      listTrades: async (stockId) => (stockId === "s1" ? [trade] : []),
      corsOrigin: ORIGIN,
    });
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.close();
  });

  async function call(path: string, init?: RequestInit) {
    const response = await fetch(`${url}${path}`, init);
    return { status: response.status, body: await response.json(), headers: response.headers };
  }

  const post = (path: string, body: string) =>
    call(path, { method: "POST", headers: { "content-type": "application/json" }, body });

  const register = (teamName: string) =>
    post("/api/auth/register", JSON.stringify({ teamName, pin: "123456" }));

  it("answers 201 to a registration and 200 to a login", async () => {
    await expect(register("Team")).resolves.toMatchObject({ status: 201, body: session });
    await expect(post("/api/auth/login", JSON.stringify({ teamName: "Team", pin: "123456" }))).resolves.toMatchObject(
      { status: 200, body: session },
    );
  });

  it("answers an organizer login with its session or its refusal, and 400 to a malformed body", async () => {
    const login = (name: string) => post("/api/auth/organizer", JSON.stringify({ name, passphrase: "x".repeat(12) }));
    await expect(login("Org")).resolves.toMatchObject({ status: 200, body: adminSession });
    await expect(login("wrong")).resolves.toMatchObject({ status: 401, body: { error: "Wrong team name or PIN." } });
    for (const body of ['{"name":"Org"', "null"]) {
      await expect(post("/api/auth/organizer", body)).resolves.toMatchObject({ status: 400 });
    }
  });

  it("locks a team's login after 5 wrong PINs, for that team only, and says so with 429", async () => {
    const login = (teamName: string) => post("/api/auth/login", JSON.stringify({ teamName, pin: "123456" }));
    for (let i = 0; i < 5; i++) await expect(login("wrong")).resolves.toMatchObject({ status: 401 });
    const locked = await login("Wrong");
    expect(locked).toMatchObject({ status: 429, body: { error: "Too many wrong attempts. Wait a minute and try again." } });
    expect(locked.headers.get("retry-after")).toBe("60");
    await expect(login("Team")).resolves.toMatchObject({ status: 200 });
  });

  it("locks the organizer login by address after 5 wrong passphrases", async () => {
    const login = (name: string) => post("/api/auth/organizer", JSON.stringify({ name, passphrase: "x".repeat(12) }));
    for (let i = 0; i < 4; i++) await expect(login("wrong")).resolves.toMatchObject({ status: 401 });
    await expect(login("Org")).resolves.toMatchObject({ status: 429 });
  });

  it("maps each refusal to its status and message", async () => {
    for (const teamName of ["taken", "closed", "unseeded", "wrong"]) {
      const { status, message } = fail[teamName] as AuthError;
      await expect(register(teamName)).resolves.toMatchObject({ status, body: { error: message } });
    }
  });

  it("answers name-status, and 400 to a missing or repeated name", async () => {
    await expect(call("/api/auth/name-status?teamName=Team")).resolves.toMatchObject({
      status: 200,
      body: { taken: true, registrationOpen: false },
    });
    const error = "Use 2 to 24 letters or numbers, with single spaces and . - _ ' & if you like.";
    for (const query of ["", "?teamName=a", "?teamName=ab&teamName=cd"]) {
      await expect(call(`/api/auth/name-status${query}`)).resolves.toMatchObject({ status: 400, body: { error } });
    }
  });

  it("returns companies only to a valid bearer token", async () => {
    const claims = { entityId: "e1", role: "participant" as const, teamName: "Team" };
    const token = signToken(claims, SECRET);
    await expect(
      call("/api/companies", { headers: { authorization: `Bearer ${token}` } }),
    ).resolves.toMatchObject({ status: 200, body: [company] });

    const refused: (string | undefined)[] = [
      undefined,
      token,
      `Basic ${token}`,
      "Bearer ",
      "Bearer nonsense",
      `Bearer ${signToken(claims, "other")}`,
    ];
    for (const authorization of refused) {
      const response = await call("/api/companies", { headers: authorization ? { authorization } : {} });
      expect(response).toMatchObject({ status: 401, body: { error: "Please log in again." } });
    }
  });

  it("returns a company's trade history only to a valid bearer token", async () => {
    const token = signToken({ entityId: "e1", role: "participant", teamName: "Team" }, SECRET);
    await expect(call("/api/trades/s1", { headers: { authorization: `Bearer ${token}` } })).resolves.toMatchObject({ status: 200, body: [trade] });
    await expect(call("/api/trades/s2", { headers: { authorization: `Bearer ${token}` } })).resolves.toMatchObject({ status: 200, body: [] });
    await expect(call("/api/trades/s1")).resolves.toMatchObject({ status: 401, body: { error: "Please log in again." } });
  });

  it("compresses a trade history for a caller that accepts it, and not for one that does not", async () => {
    const token = signToken({ entityId: "e1", role: "participant", teamName: "Team" }, SECRET);
    const ask = (encoding: string) =>
      call("/api/trades/s1", { headers: { authorization: `Bearer ${token}`, "accept-encoding": encoding } });

    const packed = await ask("gzip");
    expect(packed.headers.get("content-encoding")).toBe("gzip");
    expect(packed.body).toEqual([trade]);
    const plain = await ask("identity");
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(plain.body).toEqual([trade]);
  });

  it("does not say what it is built with", async () => {
    const { headers } = await call("/health");
    expect(headers.get("x-powered-by")).toBeNull();
  });

  it("never logs or echoes what a request carried", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(post("/api/auth/login", '{"pin":"123456",')).resolves.toMatchObject({
        status: 400,
        body: { error: "Use a name of 2 to 24 characters and a 6-digit PIN." },
      });
      expect(log).not.toHaveBeenCalled();

      await expect(register("broken")).resolves.toMatchObject({
        status: 500,
        body: { error: "Something went wrong. Try again." },
      });
      expect(log).toHaveBeenCalled();
      expect(String(log.mock.calls)).not.toContain("123456");
    } finally {
      log.mockRestore();
    }
  });

  it("allows only the configured origin and keeps the health check", async () => {
    const health = await call("/health");
    expect(health).toMatchObject({ status: 200, body: { status: "ok" } });
    expect(health.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });
});
