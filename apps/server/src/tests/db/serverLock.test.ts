import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../db/client.js";
import { acquireServerLock, type ServerLock } from "../../db/serverLock.js";
import { NETWORK_TIMEOUT_MS } from "../fixtures.js";

/** Its own key, so a server running on this database is not disturbed. */
const key = [7_042_026, 1000 + Math.floor(Math.random() * 1e6)] as const;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Checks `ready` every 200ms for up to 20s. */
async function until(ready: () => Promise<boolean> | boolean): Promise<void> {
  for (let waited = 0; !(await ready()) && waited < 20_000; waited += 200) await sleep(200);
}

/** The backends holding the test lock, by pid. */
async function holders(): Promise<number[]> {
  const rows = await prisma.$queryRaw<{ pid: number }[]>`
    SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND classid = ${key[0]}::int::oid
      AND objid = ${key[1]}::int::oid AND objsubid = 2 AND granted`;
  return rows.map((row) => row.pid);
}

describe("server lock", { timeout: NETWORK_TIMEOUT_MS }, () => {
  const locks: ServerLock[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(locks.splice(0).map((lock) => lock.release()));
  }, NETWORK_TIMEOUT_MS);

  it("makes a second server wait, saying so, until the first stops", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const first = await acquireServerLock({ key, onLost: vi.fn() });
    locks.push(first);
    let second: ServerLock | undefined;
    const waiting = acquireServerLock({ key, onLost: vi.fn(), pollMs: 100 }).then((lock) => {
      locks.push(lock);
      second = lock;
    });

    await until(() => warned.mock.calls.length > 0);
    await sleep(500);
    expect(second).toBeUndefined();
    expect(String(warned.mock.calls[0])).toMatch(/Another server holds the database/);
    expect(await holders()).toHaveLength(1);

    await first.release();
    locks.splice(locks.indexOf(first), 1);
    await waiting;
    expect(await holders()).toHaveLength(1);
  });

  it("keeps the lock on a connection left idle", async () => {
    locks.push(await acquireServerLock({ key, onLost: vi.fn() }));
    const [pid] = await holders();

    await sleep(8000);

    expect(await holders()).toEqual([pid]);
  });

  it("takes the lock again when its connection drops and no other server has it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onLost = vi.fn();
    locks.push(await acquireServerLock({ key, onLost, heartbeatMs: 300 }));
    const [pid] = await holders();

    await prisma.$queryRaw`SELECT pg_terminate_backend(${pid}::int)`;
    await until(async () => (await holders()).some((holder) => holder !== pid));

    expect(onLost).not.toHaveBeenCalled();
    const now = await holders();
    expect(now).toHaveLength(1);
    expect(now[0]).not.toBe(pid);
  });

  it("says the lock is lost when another server took it after the connection dropped", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const onLost = vi.fn();
    locks.push(await acquireServerLock({ key, onLost, heartbeatMs: 2000 }));
    const [pid] = await holders();
    const other = acquireServerLock({ key, onLost: vi.fn(), pollMs: 50 }).then((lock) => locks.push(lock));

    await prisma.$queryRaw`SELECT pg_terminate_backend(${pid}::int)`;
    await other;
    await until(() => onLost.mock.calls.length > 0);

    expect(onLost).toHaveBeenCalledTimes(1);
  });
});
