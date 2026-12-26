import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import jwt from "jsonwebtoken";
import {
  BOT_NAME_PREFIX,
  JOIN_CODE_LENGTH,
  JOIN_CODE_REFUSED,
  NAME_TAKEN,
  ORGANIZER_PASSPHRASE_MAX,
  ORGANIZER_PASSPHRASE_MIN,
  ORGANIZER_PREFIX,
  PIN_LENGTH,
  REGISTRATION_PAUSED_MESSAGE,
  STARTER_SHARES,
  STARTING_CASH,
  SUSPENDED_MESSAGE,
  TEAM_NAME_MAX,
  TEAM_NAME_MIN,
  normalizeJoinCode,
  type AuthRequest,
  type Company,
  type NameStatus,
  type OrganizerRequest,
  type RegisterRequest,
  type Session,
  type TokenClaims,
} from "@trade-rush/shared";
import * as joinCodeRepo from "../db/repositories/joinCodeRepo.js";
import * as userRepo from "../db/repositories/userRepo.js";
import type { EntityService } from "./entityService.js";

// Longer than the event day: a team that registers in the lobby must not be signed out mid-session.
const TOKEN_LIFE = "12h";
const SALT_BYTES = 16;
const KEY_BYTES = 64;

export const BAD_SHAPE = `Use a name of ${TEAM_NAME_MIN} to ${TEAM_NAME_MAX} characters and a ${PIN_LENGTH}-digit PIN.`;
/** For the name check, which is asked before there is a PIN to speak of. */
const BAD_NAME = `Use ${TEAM_NAME_MIN} to ${TEAM_NAME_MAX} letters or numbers, with single spaces and . - _ ' & if you like.`;
const WRONG_LOGIN = "Wrong team name or PIN.";
const BOT_NAME_RESERVED = `Names starting with “${BOT_NAME_PREFIX}” are reserved. Choose another name.`;
const BAD_ORGANIZER = `Use a name of ${TEAM_NAME_MIN} to ${TEAM_NAME_MAX} characters and a passphrase of ${ORGANIZER_PASSPHRASE_MIN} to ${ORGANIZER_PASSPHRASE_MAX} characters.`;
const WRONG_ORGANIZER = "Wrong name or passphrase.";
/** Checked against when there is no such organizer, so an unknown name takes as long as a wrong passphrase. */
const NO_HASH = `${"00".repeat(SALT_BYTES)}:${"00".repeat(KEY_BYTES)}`;

/** Letters, marks, digits and . - _ ' & in words separated by single spaces. */
const NAME_SHAPE = /^[\p{L}\p{M}\p{Nd}._'&-]+( [\p{L}\p{M}\p{Nd}._'&-]+)*$/u;

/** A refusal whose message is safe to show the caller. */
export class AuthError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 409 | 503,
    message: string,
  ) {
    super(message);
  }
}

export function signToken(claims: TokenClaims, secret: string): string {
  return jwt.sign(claims, secret, { algorithm: "HS256", expiresIn: TOKEN_LIFE });
}

/** Throws unless this server signed the token and it has not expired. */
export function verifyToken(token: string, secret: string): TokenClaims {
  const { entityId, role, teamName } = jwt.verify(token, secret, { algorithms: ["HS256"] }) as TokenClaims;
  return { ...(typeof entityId === "string" && { entityId }), role, teamName };
}

// Asynchronous, so hashing never stalls the order path.
const derive = promisify(scrypt) as (pin: string, salt: Buffer, length: number) => Promise<Buffer>;

async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(pin, salt, KEY_BYTES);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

async function pinMatches(pin: string, stored: string): Promise<boolean> {
  const [salt = "", hash = ""] = stored.split(":");
  const actual = await derive(pin, Buffer.from(salt, "hex"), KEY_BYTES);
  const expected = Buffer.from(hash, "hex");
  // timingSafeEqual throws on unequal lengths, and a malformed stored hash is just a wrong login.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Input comes straight from a request, so its types are checked here. Throws AuthError. */
export function parseName(
  teamName: unknown,
  refusal = BAD_SHAPE,
): { name: string; teamCode: string } {
  // One spelling per visible name. Phone keyboards type a curly apostrophe for a plain one.
  const name = typeof teamName === "string" ? teamName.normalize("NFKC").replace(/\u2019/g, "'").trim() : "";
  if (
    name.length < TEAM_NAME_MIN ||
    name.length > TEAM_NAME_MAX ||
    !NAME_SHAPE.test(name) ||
    // Some letters and marks display as nothing.
    /\p{Default_Ignorable_Code_Point}/u.test(name) ||
    !/[\p{L}\p{Nd}]/u.test(name)
  ) {
    throw new AuthError(400, refusal);
  }
  return { name, teamCode: name.toLowerCase() };
}

/** A body that is missing or not an object has no name and no PIN, so it is refused like a bad one. */
function parseRequest(request: unknown): { teamName: unknown; pin: unknown; joinCode?: unknown } {
  if (typeof request !== "object" || request === null) throw new AuthError(400, BAD_SHAPE);
  return request as { teamName: unknown; pin: unknown; joinCode?: unknown };
}

function parsePin(pin: unknown): string {
  if (typeof pin !== "string" || pin.length !== PIN_LENGTH || !/^\d+$/.test(pin)) {
    throw new AuthError(400, BAD_SHAPE);
  }
  return pin;
}

function parseOrganizer(request: unknown): { name: string; teamCode: string; passphrase: string } {
  if (typeof request !== "object" || request === null) throw new AuthError(400, BAD_ORGANIZER);
  const body = request as Partial<OrganizerRequest>;
  const { name, teamCode } = parseName(body.name, BAD_ORGANIZER);
  const { passphrase } = body;
  if (
    typeof passphrase !== "string" ||
    passphrase.length < ORGANIZER_PASSPHRASE_MIN ||
    passphrase.length > ORGANIZER_PASSPHRASE_MAX
  ) {
    throw new AuthError(400, BAD_ORGANIZER);
  }
  return { name, teamCode: ORGANIZER_PREFIX + teamCode, passphrase };
}

export class AuthService {
  constructor(
    private deps: {
      entities: EntityService;
      secret: string;
      isRegistrationOpen: () => Promise<boolean>;
      /** The organizer has paused registration (memory, so cheap). Absent where nothing can pause it. */
      isRegistrationPaused?: () => boolean;
      listCompanies: () => Promise<Company[]>;
      /** Called with each team registered, so other services learn its name. */
      onRegistered?: (team: { entityId: string; name: string; teamCode: string }) => void;
      /** A suspended team gets the right PIN and is still refused. */
      isSuspended?: (entityId: string) => boolean;
    },
  ) {}

  async register(request: RegisterRequest): Promise<Session> {
    const { teamName, pin, joinCode } = parseRequest(request);
    const { name, teamCode } = parseName(teamName);
    // The market bots' names, so no team can pass for one.
    if (teamCode.startsWith(BOT_NAME_PREFIX.toLowerCase())) throw new AuthError(400, BOT_NAME_RESERVED);
    const goodPin = parsePin(pin);
    // Ahead of the hash, which is slow on purpose, so nobody without a card can make the server do it.
    await this.assertRegistering();
    const code = typeof joinCode === "string" ? normalizeJoinCode(joinCode) : "";
    if (code.length !== JOIN_CODE_LENGTH || !(await joinCodeRepo.isUnused(code))) throw new AuthError(403, JOIN_CODE_REFUSED);
    const pinHash = await hashPin(goodPin);
    const companies = await this.deps.listCompanies();
    // And again last, to keep the gap between this check and the write small.
    await this.assertRegistering();
    if (companies.length === 0) throw new AuthError(503, "The market is not set up yet.");

    const entity = await userRepo.createParticipant({
      joinCode: code,
      teamCode,
      pinHash,
      name,
      cash: STARTING_CASH,
      positions: companies.map((company) => ({
        stockId: company.id,
        quantity: STARTER_SHARES,
        averageCost: company.openingPrice,
      })),
    });
    if (entity === "name_taken") throw new AuthError(409, NAME_TAKEN);
    if (entity === "code_used") throw new AuthError(403, JOIN_CODE_REFUSED);

    this.deps.entities.hydrate(entity);
    this.deps.onRegistered?.({ entityId: entity.id, name, teamCode });
    return this.session({ entityId: entity.id, role: "participant", teamName: name });
  }

  private async assertRegistering(): Promise<void> {
    if (!(await this.deps.isRegistrationOpen())) throw new AuthError(403, "Registration is closed.");
    if (this.deps.isRegistrationPaused?.()) throw new AuthError(403, REGISTRATION_PAUSED_MESSAGE);
  }

  async login(request: AuthRequest): Promise<Session> {
    const body = parseRequest(request);
    const { teamCode } = parseName(body.teamName);
    const pin = parsePin(body.pin);
    const user = await userRepo.findByTeamCode(teamCode);
    if (!user?.entityId || !user.entity || !(await pinMatches(pin, user.pinHash))) {
      throw new AuthError(401, WRONG_LOGIN);
    }
    if (user.role === "participant" && this.deps.isSuspended?.(user.entityId)) throw new AuthError(403, SUSPENDED_MESSAGE);
    return this.session({ entityId: user.entityId, role: user.role, teamName: user.entity.name });
  }

  async organizerLogin(request: unknown): Promise<Session> {
    const { name, teamCode, passphrase } = parseOrganizer(request);
    const user = await userRepo.findByTeamCode(teamCode);
    const matches = await pinMatches(passphrase, user?.pinHash ?? NO_HASH);
    if (!user || user.role !== "admin" || !matches) throw new AuthError(401, WRONG_ORGANIZER);
    return this.session({ role: "admin", teamName: name });
  }

  /** The organizer's account is made by script, not over HTTP. */
  async createOrganizer(name: string, passphrase: string): Promise<void> {
    const parsed = parseOrganizer({ name, passphrase });
    const pinHash = await hashPin(parsed.passphrase);
    if (!(await userRepo.createOrganizer({ teamCode: parsed.teamCode, pinHash }))) {
      throw new AuthError(409, `An organizer named "${parsed.name}" already exists.`);
    }
  }

  async nameStatus(teamName: string): Promise<NameStatus> {
    const { teamCode } = parseName(teamName, BAD_NAME);
    const [user, registrationOpen] = await Promise.all([
      userRepo.findByTeamCode(teamCode),
      this.deps.isRegistrationOpen(),
    ]);
    const paused = registrationOpen && this.deps.isRegistrationPaused?.() === true;
    return paused
      ? { taken: user !== null, registrationOpen: false, registrationPaused: true }
      : { taken: user !== null, registrationOpen };
  }

  /** The organizer's remedy for a forgotten PIN. Not exposed over HTTP. */
  async resetPin(teamName: string, pin: string): Promise<void> {
    const { name, teamCode } = parseName(teamName);
    const pinHash = await hashPin(parsePin(pin));
    if (!(await userRepo.updatePinHash(teamCode, pinHash))) {
      throw new AuthError(401, `No team named "${name}".`);
    }
  }

  private session(claims: TokenClaims): Session {
    return { token: signToken(claims, this.deps.secret), teamName: claims.teamName, role: claims.role };
  }
}
