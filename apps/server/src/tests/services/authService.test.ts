import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  JOIN_CODE_REFUSED,
  REGISTRATION_PAUSED_MESSAGE,
  SUSPENDED_MESSAGE,
  type AuthRequest,
  type Company,
  type TokenClaims,
} from "@trade-rush/shared";
import { BOT_NAMES } from "../../config/constants.js";
import { prisma } from "../../db/client.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import { createJoinCodes } from "../../services/joinCodes.js";
import * as stockRepo from "../../db/repositories/stockRepo.js";
import { AuthService, signToken, verifyToken } from "../../services/authService.js";
import { EntityService } from "../../services/entityService.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

const SECRET = "test-secret";
const claims: TokenClaims = { entityId: "e1", role: "participant", teamName: "Team" };

describe("tokens", () => {
  it("round-trips the claims and nothing else", () => {
    expect(verifyToken(signToken(claims, SECRET), SECRET)).toEqual(claims);
  });

  it("outlasts the event day", () => {
    const payload = jwt.decode(signToken(claims, SECRET)) as { iat: number; exp: number };
    expect(payload.exp - payload.iat).toBe(12 * 60 * 60);
  });

  it("rejects a tampered token", () => {
    expect(() => verifyToken(signToken(claims, "other"), SECRET)).toThrow();
  });

  it("rejects an unsigned or differently signed token", () => {
    expect(() => verifyToken(jwt.sign(claims, "", { algorithm: "none" }), SECRET)).toThrow();
    expect(() => verifyToken(jwt.sign(claims, SECRET, { algorithm: "HS512" }), SECRET)).toThrow();
  });
});

describe("AuthService", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let market: Awaited<ReturnType<typeof createMarket>>;
  let company: Company;
  let entities: EntityService;
  let auth: AuthService;
  let companies: Company[];
  let open: boolean;
  let name: string;

  const codes: string[] = [];

  /** A code of this test's own, deleted after it. */
  async function freshCode(): Promise<string> {
    const [code] = await createJoinCodes(1);
    codes.push(code!);
    return code!;
  }

  /** Registers as a student with an unused code would. */
  const signUp = async (request: AuthRequest, service = auth) =>
    service.register({ ...request, joinCode: await freshCode() });

  beforeAll(async () => {
    market = await createMarket([]);
    company = {
      id: market.stockId,
      symbol: "TEST",
      name: "Test stock",
      sector: "Test",
      risk: "low",
      profile: "Test stock",
      openingPrice: 100,
    };
  }, NETWORK_TIMEOUT_MS);

  beforeEach(() => {
    name = `Team ${randomUUID().slice(0, 8)}`;
    open = true;
    companies = [company];
    entities = new EntityService();
    auth = new AuthService({
      entities,
      secret: SECRET,
      isRegistrationOpen: async () => open,
      listCompanies: async () => companies,
    });
  });

  afterEach(async () => {
    await prisma.user.deleteMany({ where: { teamCode: { startsWith: `organizer:${name.toLowerCase()}` } } });
    const users = await prisma.user.findMany({ where: { teamCode: { startsWith: name.toLowerCase() } } });
    const ids = users.flatMap((user) => (user.entityId ? [user.entityId] : []));
    await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    await prisma.position.deleteMany({ where: { entityId: { in: ids } } });
    await prisma.entity.deleteMany({ where: { id: { in: ids } } });
    await prisma.joinCode.deleteMany({ where: { code: { in: codes.splice(0) } } });
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    await market?.cleanup();
  }, NETWORK_TIMEOUT_MS);

  it("creates a funded entity that is usable at once", async () => {
    const session = await signUp({ teamName: `  ${name} `, pin: "123456" });
    expect(session).toMatchObject({ teamName: name, role: "participant" });
    const entityId = verifyToken(session.token, SECRET).entityId!;
    expect(entities.get(entityId)).toMatchObject({
      cash: 80000,
      holdings: { [company.id]: 20 },
      averageCost: { [company.id]: 100 },
    });
  });

  describe("join codes", () => {
    const refused = { status: 403, message: JOIN_CODE_REFUSED };

    it("registers one team per code, however the code is typed", async () => {
      const code = await freshCode();
      const typed = ` ${code.slice(0, 4).toLowerCase()} - ${code.slice(4)} `;
      await expect(auth.register({ teamName: name, pin: "123456", joinCode: typed })).resolves.toMatchObject({ teamName: name });

      await expect(auth.register({ teamName: `${name}2`, pin: "123456", joinCode: code })).rejects.toMatchObject(refused);
      expect(await prisma.entity.count({ where: { name: `${name}2` } })).toBe(0);
      const { user } = await prisma.joinCode.findUniqueOrThrow({ where: { code }, include: { user: true } });
      expect(user?.teamCode).toBe(name.toLowerCase());
    });

    it("lets only one of many registrations racing for one code through, and leaves nothing of the rest", async () => {
      const joinCode = await freshCode();
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, (_, i) => auth.register({ teamName: `${name}${i}`, pin: "123456", joinCode })),
      );

      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      for (const result of results) if (result.status === "rejected") expect(result.reason).toMatchObject(refused);
      expect(await prisma.user.count({ where: { teamCode: { startsWith: name.toLowerCase() } } })).toBe(1);
      expect(await prisma.entity.count({ where: { name: { startsWith: name } } })).toBe(1);
    });

    it("keeps the code for another name when the first one is taken", async () => {
      await signUp({ teamName: name, pin: "123456" });
      const joinCode = await freshCode();
      await expect(auth.register({ teamName: name, pin: "123456", joinCode })).rejects.toMatchObject({ status: 409 });
      await expect(auth.register({ teamName: `${name}2`, pin: "123456", joinCode })).resolves.toMatchObject({ role: "participant" });
    });

    it.each(["AAAAAAAA", "", "short", undefined, 42, { code: 1 }])("refuses %o", async (joinCode) => {
      await expect(auth.register({ teamName: name, pin: "123456", joinCode: joinCode as string })).rejects.toMatchObject(refused);
    });

    it("answers a flood of wrong codes without hashing a PIN for any of them", async () => {
      const attempt = () => auth.register({ teamName: name, pin: "123456", joinCode: "AAAAAAAA" }).catch(() => undefined);
      await attempt();
      const cpu = process.cpuUsage();
      await Promise.all(Array.from({ length: 50 }, attempt));
      const spent = process.cpuUsage(cpu);
      // 50 hashes cost seconds of processor time; 50 lookups a small part of one.
      expect((spent.user + spent.system) / 1000).toBeLessThan(1000);
    });

    it("says registration is closed rather than anything about the code", async () => {
      open = false;
      await expect(auth.register({ teamName: name, pin: "123456", joinCode: "AAAAAAAA" })).rejects.toMatchObject({
        message: "Registration is closed.",
      });
    });
  });

  it("refuses a suspended team's login with 403 after the right PIN, and a wrong PIN stays 401", async () => {
    const session = await signUp({ teamName: name, pin: "123456" });
    const entityId = verifyToken(session.token, SECRET).entityId!;
    const suspended = new Set([entityId]);
    const guarded = new AuthService({
      entities,
      secret: SECRET,
      isRegistrationOpen: async () => open,
      listCompanies: async () => companies,
      isSuspended: (id) => suspended.has(id),
    });

    await expect(guarded.login({ teamName: name, pin: "123456" })).rejects.toMatchObject({ status: 403, message: SUSPENDED_MESSAGE });
    await expect(guarded.login({ teamName: name, pin: "000000" })).rejects.toMatchObject({ status: 401 });
    suspended.clear();
    await expect(guarded.login({ teamName: name, pin: "123456" })).resolves.toMatchObject({ role: "participant" });
  });

  it("tells the caller about a new team", async () => {
    const seen: unknown[] = [];
    const watched = new AuthService({
      entities,
      secret: SECRET,
      isRegistrationOpen: async () => open,
      listCompanies: async () => companies,
      onRegistered: (team) => seen.push(team),
    });
    const session = await signUp({ teamName: name, pin: "123456" }, watched);
    expect(seen).toEqual([{ entityId: verifyToken(session.token, SECRET).entityId, name, teamCode: name.toLowerCase() }]);
  });

  it("stores a salted hash, never the PIN", async () => {
    await signUp({ teamName: name, pin: "123456" });
    await signUp({ teamName: `${name}2`, pin: "123456" });
    const users = await prisma.user.findMany({ where: { teamCode: { startsWith: name.toLowerCase() } } });
    const [first, second] = users.map((user) => user.pinHash);
    expect(first).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(first).not.toBe(second);
  });

  it("treats names as equal ignoring case and outer spaces, even when simultaneous", async () => {
    const results = await Promise.allSettled([
      signUp({ teamName: name, pin: "123456" }),
      signUp({ teamName: ` ${name.toUpperCase()}`, pin: "654321" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject({
      status: 409,
      message: "This name is taken. Enter its PIN to log in, or choose another name.",
    });
    // The loser's entity is rolled back with its user.
    expect(await prisma.entity.count({ where: { name: { equals: name, mode: "insensitive" } } })).toBe(1);
  });

  it("refuses registration while the organizer has paused it, says why, and still logs teams in", async () => {
    let paused = false;
    auth = new AuthService({
      entities,
      secret: SECRET,
      isRegistrationOpen: async () => open,
      isRegistrationPaused: () => paused,
      listCompanies: async () => companies,
    });
    await signUp({ teamName: name, pin: "123456" });
    paused = true;

    await expect(signUp({ teamName: `${name}2`, pin: "123456" })).rejects.toMatchObject({
      status: 403,
      message: REGISTRATION_PAUSED_MESSAGE,
    });
    await expect(auth.nameStatus(`${name}2`)).resolves.toEqual({ taken: false, registrationOpen: false, registrationPaused: true });
    await expect(auth.login({ teamName: name, pin: "123456" })).resolves.toMatchObject({ role: "participant" });
    expect(await prisma.entity.count({ where: { name: { equals: `${name}2`, mode: "insensitive" } } })).toBe(0);

    paused = false;
    await expect(signUp({ teamName: `${name}2`, pin: "123456" })).resolves.toMatchObject({ role: "participant" });

    // Once the market opens, it is closed, not paused.
    paused = true;
    open = false;
    await expect(signUp({ teamName: `${name}3`, pin: "123456" })).rejects.toMatchObject({ message: "Registration is closed." });
    await expect(auth.nameStatus(`${name}3`)).resolves.toEqual({ taken: false, registrationOpen: false });
  });

  it("refuses registration once trading opens but still logs in", async () => {
    await signUp({ teamName: name, pin: "123456" });
    open = false;
    await expect(signUp({ teamName: `${name}2`, pin: "123456" })).rejects.toMatchObject({
      status: 403,
      message: "Registration is closed.",
    });
    await expect(auth.login({ teamName: ` ${name.toUpperCase()} `, pin: "123456" })).resolves.toMatchObject({
      role: "participant",
      teamName: name,
    });
    await expect(auth.login({ teamName: name, pin: "000000" })).rejects.toMatchObject({
      status: 401,
      message: "Wrong team name or PIN.",
    });
    await expect(auth.login({ teamName: `${name}x`, pin: "123456" })).rejects.toMatchObject({
      status: 401,
      message: "Wrong team name or PIN.",
    });
  });

  it("rejects a badly shaped name or PIN", async () => {
    const bad = { status: 400, message: "Use a name of 2 to 24 characters and a 6-digit PIN." };
    const requests = [
      { teamName: " a ", pin: "123456" },
      { teamName: "a".repeat(25), pin: "123456" },
      { teamName: "bad\u0000name", pin: "123456" },
      { teamName: name, pin: "12345" },
      { teamName: name, pin: "1234567" },
      { teamName: name, pin: "12345a" },
      { teamName: name, pin: 123456 as unknown as string },
      { teamName: undefined as unknown as string, pin: "123456" },
    ];
    for (const request of requests) {
      await expect(auth.register(request as never)).rejects.toMatchObject(bad);
      await expect(auth.login(request)).rejects.toMatchObject(bad);
    }
  });

  it("keeps names starting with Market bot for the market bots, which no login can reach", async () => {
    const reserved = { status: 400, message: "Names starting with “Market bot” are reserved. Choose another name." };
    for (const teamName of ["Market bot", "market BOT 2", "Ｍarket bot"]) {
      const outcome = await signUp({ teamName, pin: "123456" }).catch((error: unknown) => error);
      // Wrongly let through: its rows are deleted before the test fails.
      if (outcome && typeof outcome === "object" && "token" in outcome) {
        const entityId = verifyToken(outcome.token as string, SECRET).entityId!;
        await prisma.user.deleteMany({ where: { entityId } });
        await prisma.position.deleteMany({ where: { entityId } });
        await prisma.entity.deleteMany({ where: { id: entityId } });
      }
      expect(outcome, teamName).toMatchObject(reserved);
    }
    expect(await prisma.user.count({ where: { teamCode: { startsWith: "market bot" } } })).toBe(0);
    // Deleted afterwards with this test's other names.
    name = `Marketeers ${randomUUID().slice(0, 8)}`;
    await expect(signUp({ teamName: name, pin: "123456" })).resolves.toMatchObject({ teamName: name });
    for (const teamName of Object.values(BOT_NAMES)) {
      await expect(auth.login({ teamName, pin: "123456" })).rejects.toMatchObject({ status: 400 });
    }
    await expect(auth.login({ teamName: "Market bot", pin: "123456" })).rejects.toMatchObject({ status: 401 });
  });

  it("answers 400, not a crash, to a request that is not an object", async () => {
    const bad = { status: 400, message: "Use a name of 2 to 24 characters and a 6-digit PIN." };
    for (const request of [undefined, null, "text", 42, true]) {
      await expect(auth.register(request as never)).rejects.toMatchObject(bad);
      await expect(auth.login(request as never)).rejects.toMatchObject(bad);
    }
  });

  it("answers the normal 401 when a stored hash is the wrong length", async () => {
    await signUp({ teamName: name, pin: "123456" });
    for (const pinHash of ["", "abcd", "ab:cd", `${"00".repeat(16)}:${"00".repeat(10)}`, `${"00".repeat(16)}:${"00".repeat(70)}`]) {
      await prisma.user.updateMany({ where: { teamCode: name.toLowerCase() }, data: { pinHash } });
      await expect(auth.login({ teamName: name, pin: "123456" })).rejects.toMatchObject({
        status: 401,
        message: "Wrong team name or PIN.",
      });
    }
  });

  it("rejects names that would display as blank, reversed or as another team", async () => {
    const names = [
      "​​", // zero-width spaces
      "Alpha​",
      "Al‍pha",
      "‮ahplA", // right-to-left override
      "Alpha⁦x⁩",
      "ㅤㅤ", // Hangul filler, a "letter" that shows nothing
      "Alpha️", // variation selector, an invisible "mark"
      "Al͏pha",
      "Al  pha",
      "..",
      "́́",
      "Al<pha>",
    ];
    companies = []; // So that a name wrongly let through still writes nothing.
    for (const teamName of names) {
      const request = { teamName, pin: "123456" };
      await expect(auth.register(request as never), JSON.stringify(teamName)).rejects.toMatchObject({ status: 400 });
      await expect(auth.login(request)).rejects.toMatchObject({ status: 400 });
      await expect(auth.nameStatus(teamName)).rejects.toMatchObject({ status: 400 });
      await expect(auth.resetPin(teamName, "123456")).rejects.toMatchObject({ status: 400 });
    }
  });

  it("accepts Indian scripts and the allowed punctuation", async () => {
    for (const teamName of ["टीम रॉकेट", "தமிழ் அணி", "ಕನ್ನಡ ತಂಡ", "മലയാളം", "বাংলা ১২", "A.B-C_D'E & F"]) {
      await expect(auth.nameStatus(teamName), teamName).resolves.toMatchObject({ registrationOpen: true });
    }
  });

  it("treats composed, decomposed and full-width spellings as one team", async () => {
    const composed = `${name} José`;
    const decomposed = `${name} José`;
    await expect(signUp({ teamName: decomposed, pin: "123456" })).resolves.toMatchObject({
      teamName: composed,
    });
    await expect(signUp({ teamName: composed, pin: "123456" })).rejects.toMatchObject({ status: 409 });
    await expect(auth.nameStatus(composed.replace(" ", " "))).resolves.toMatchObject({ taken: true });
    await expect(auth.nameStatus(composed.replace("T", "Ｔ"))).resolves.toMatchObject({ taken: true });
    await auth.resetPin(composed, "222222");
    await expect(auth.login({ teamName: decomposed, pin: "222222" })).resolves.toMatchObject({
      teamName: composed,
    });
  });

  it("reads a phone's curly apostrophe as a plain one", async () => {
    await signUp({ teamName: `${name} D'x`, pin: "123456" });
    await expect(auth.login({ teamName: `${name} D’x`, pin: "123456" })).resolves.toMatchObject({
      teamName: `${name} D'x`,
    });
  });

  it("refuses to register before the companies are seeded", async () => {
    companies = [];
    await expect(signUp({ teamName: name, pin: "123456" })).rejects.toMatchObject({
      status: 503,
      message: "The market is not set up yet.",
    });
  });

  it("says whether a name is taken and registration open", async () => {
    await expect(auth.nameStatus(name)).resolves.toEqual({ taken: false, registrationOpen: true });
    await signUp({ teamName: name, pin: "123456" });
    open = false;
    await expect(auth.nameStatus(` ${name.toUpperCase()}`)).resolves.toEqual({
      taken: true,
      registrationOpen: false,
    });
    await expect(auth.nameStatus("a")).rejects.toMatchObject({ status: 400 });
  });

  it("resets a forgotten PIN", async () => {
    await signUp({ teamName: name, pin: "123456" });
    await auth.resetPin(name.toUpperCase(), "222222");
    await expect(auth.login({ teamName: name, pin: "222222" })).resolves.toMatchObject({ teamName: name });
    await expect(auth.login({ teamName: name, pin: "123456" })).rejects.toMatchObject({ status: 401 });
    await expect(auth.resetPin(`${name}x`, "222222")).rejects.toThrow(/No team named/);
    await expect(auth.resetPin(name, "22")).rejects.toMatchObject({ status: 400 });
  });

  describe("organizers", () => {
    const passphrase = "correct horse battery";
    const wrong = { status: 401, message: "Wrong name or passphrase." };

    it("stores an admin with no entity and a hash that is not the passphrase", async () => {
      await auth.createOrganizer(`  ${name} `, passphrase);
      const user = await prisma.user.findUnique({ where: { teamCode: `organizer:${name.toLowerCase()}` } });
      expect(user).toMatchObject({ role: "admin", entityId: null });
      expect(user?.pinHash).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
      expect(user?.pinHash).not.toContain(passphrase);
    });

    it("refuses a duplicate name, ignoring case", async () => {
      await auth.createOrganizer(name, passphrase);
      await expect(auth.createOrganizer(name.toUpperCase(), passphrase)).rejects.toMatchObject({ status: 409 });
    });

    it("logs in with the right passphrase, to a session whose token has no entity", async () => {
      await auth.createOrganizer(name, passphrase);
      const session = await auth.organizerLogin({ name: ` ${name} `, passphrase });
      expect(session).toMatchObject({ teamName: name, role: "admin" });
      expect(verifyToken(session.token, SECRET)).toEqual({ role: "admin", teamName: name });
      // The name is matched ignoring case; the session shows it as typed, cleaned.
      await expect(auth.organizerLogin({ name: name.toUpperCase(), passphrase })).resolves.toMatchObject({ role: "admin" });
    });

    it("gives a wrong passphrase and an unknown name the same refusal", async () => {
      await auth.createOrganizer(name, passphrase);
      await expect(auth.organizerLogin({ name, passphrase: "another passphrase" })).rejects.toMatchObject(wrong);
      await expect(auth.organizerLogin({ name: `${name}x`, passphrase })).rejects.toMatchObject(wrong);
    });

    it("refuses a passphrase of the wrong length and a body that is not an object", async () => {
      await auth.createOrganizer(name, passphrase);
      for (const bad of ["x".repeat(11), "x".repeat(129), 123456789012, undefined]) {
        await expect(auth.organizerLogin({ name, passphrase: bad as string })).rejects.toMatchObject({ status: 400 });
        await expect(auth.createOrganizer(name, bad as string)).rejects.toMatchObject({ status: 400 });
      }
      await expect(auth.organizerLogin({ name: "a", passphrase })).rejects.toMatchObject({ status: 400 });
      for (const request of [undefined, null, "text", 42]) {
        await expect(auth.organizerLogin(request)).rejects.toMatchObject({ status: 400 });
      }
    });

    it("keeps participants and organizers apart", async () => {
      await signUp({ teamName: name, pin: "123456" });
      await expect(auth.organizerLogin({ name, passphrase: "123456123456" })).rejects.toMatchObject(wrong);
      await expect(auth.login({ teamName: `organizer:${name}`, pin: "123456" })).rejects.toMatchObject({ status: 400 });

      const other = `${name}2`;
      await auth.createOrganizer(other, passphrase);
      await expect(auth.login({ teamName: other, pin: "123456" })).rejects.toMatchObject({ status: 401 });
    });
  });

  it("survives a restart", async () => {
    const { token } = await signUp({ teamName: name, pin: "123456" });
    const entityId = verifyToken(token, SECRET).entityId!;
    const reloaded = (await entityRepo.loadAll()).find((e) => e.id === entityId);
    expect(reloaded).toEqual(entities.get(entityId));
  });

  it("reads stored companies with plain numbers", async () => {
    const stored = (await stockRepo.findAll()).find((c) => c.id === company.id);
    expect(stored).toEqual({ ...company, symbol: expect.stringMatching(/^TEST-/) });
  });
});
