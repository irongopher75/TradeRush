import { PrismaClient } from "@prisma/client";
import { databaseUrl } from "./client.js";
import { retry } from "./retry.js";

/** The advisory lock only a Trade Rush server takes: two int4 keys, as pg_locks shows them. */
export const SERVER_LOCK_KEY: readonly [number, number] = [7_042_026, 1];
const POLL_MS = 2000;
const WAIT_LOG_MS = 10_000;
const HEARTBEAT_MS = 30_000;
/**
 * Prisma closes a connection idle for longer than max_idle_connection_lifetime, and the lock goes
 * with it, so the lock's own connection is given a year. The heartbeat keeps it busy as well.
 */
const LOCK_CONNECTION = { connection_limit: "1", max_idle_connection_lifetime: "31536000" };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface ServerLock {
  release(): Promise<void>;
}

interface Options {
  key?: readonly [number, number];
  /** The lock was lost and another server now holds it. */
  onLost: () => void;
  pollMs?: number;
  heartbeatMs?: number;
}

/**
 * Waits until this is the only server working on the database, then holds a Postgres advisory
 * lock until the process ends or `release` is called. Postgres releases it when its connection
 * closes, so an old server that exits frees it.
 *
 * The heartbeat checks that the lock is still held on this connection. If the connection dropped,
 * it takes the lock again; if another server took it first, `onLost` is called.
 */
export async function acquireServerLock({
  key = SERVER_LOCK_KEY,
  onLost,
  pollMs = POLL_MS,
  heartbeatMs = HEARTBEAT_MS,
}: Options): Promise<ServerLock> {
  const [high, low] = key;
  const client = new PrismaClient({ datasourceUrl: databaseUrl(LOCK_CONNECTION) });
  const tryLock = async () =>
    (await client.$queryRaw<{ locked: boolean }[]>`
      SELECT pg_try_advisory_lock(${high}::int, ${low}::int) AS locked`)[0]!.locked;

  let loggedAt = 0;
  // The first contact with the database: it may be briefly out of reach as the server starts.
  while (!(await retry(tryLock))) {
    if (Date.now() - loggedAt >= WAIT_LOG_MS) {
      console.warn("Another server holds the database. Waiting for it to stop before starting.");
      loggedAt = Date.now();
    }
    await sleep(pollMs);
  }

  // Each beat is scheduled after the last one ends, so slow checks never pile up.
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const beat = async () => {
    try {
      const [row] = await client.$queryRaw<{ held: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = ${high}::int::oid
            AND objid = ${low}::int::oid AND objsubid = 2 AND granted AND pid = pg_backend_pid()
        ) AS held`;
      if (!row!.held && !(await tryLock())) {
        console.error("Another server has taken the database lock.");
        stopped = true;
        onLost();
      }
    } catch (error) {
      // Tried again on the next beat, on a new connection.
      console.error(`Checking the database lock failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    if (!stopped) (timer = setTimeout(beat, heartbeatMs)).unref();
  };
  (timer = setTimeout(beat, heartbeatMs)).unref();

  return {
    async release() {
      stopped = true;
      clearTimeout(timer);
      // Closing the connection releases the lock too, so a failed unlock changes nothing.
      await client.$queryRaw`SELECT pg_advisory_unlock(${high}::int, ${low}::int)`.catch(() => undefined);
      await client.$disconnect();
    },
  };
}
