import { PrismaClient, type Prisma } from "@prisma/client";

/** Postgres ends any statement still running after this long, matching the write queue's wait. */
const STATEMENT_TIMEOUT_MS = 10_000;
/** A connection silent this long while a statement is out is treated as dead. */
const SOCKET_TIMEOUT_S = 15;

/** The database URL from the environment, with the timeouts added. Never logged. */
export function databaseUrl(extra: Record<string, string> = {}): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  const url = new URL(raw);
  url.searchParams.set("options", `-c statement_timeout=${STATEMENT_TIMEOUT_MS}`);
  url.searchParams.set("socket_timeout", String(SOCKET_TIMEOUT_S));
  for (const [key, value] of Object.entries(extra)) url.searchParams.set(key, value);
  return url.toString();
}

/** Query events only under test, where they count statements. */
export const prisma = new PrismaClient<Prisma.PrismaClientOptions, "query">({
  datasourceUrl: databaseUrl(),
  log: process.env.VITEST ? [{ emit: "event", level: "query" }] : [],
});
