import { afterEach, describe, expect, it, vi } from "vitest";
import type { Write } from "../../db/repositories/saveWrite.js";
import { roundLedger } from "../../services/roundLedger.js";
import type { SavedRound } from "../../services/roundService.js";

const SAVED: SavedRound = { phase: "running", stepIndex: 2, elapsedMs: 1500, overrides: ["loans"], interestDue: false };

function setup(latest: Record<string, unknown> | null = null) {
  const written: Write[] = [];
  const findLatest = vi.fn(async () => latest);
  return { ledger: roundLedger({ push: (write) => void written.push(write) }, findLatest), written, findLatest };
}
const itemOf = (write: Write) => ("feed" in write ? write.feed.item : undefined);

afterEach(() => {
  vi.useRealTimers();
});

describe("roundLedger", () => {
  it("queues each save as a round ledger event that credits nobody", async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    const { ledger, written } = setup();
    await ledger.save(SAVED);

    expect(written).toEqual([
      { feed: { item: { id: expect.any(String), type: "round", postedAt: 1_700_000_000_000, details: SAVED }, credits: [] } },
    ]);
  });

  it("gives saves made in the same millisecond ids that sort in the order they were made", async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    const { ledger, written } = setup();
    for (let stepIndex = 0; stepIndex < 12; stepIndex++) await ledger.save({ ...SAVED, stepIndex });

    const ids = written.map((write) => itemOf(write)!.id);
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(12);
  });

  it("loads the latest saved round, or nothing when there is none or the row is not one", async () => {
    const found = setup({ ...SAVED });
    expect(await found.ledger.load()).toEqual(SAVED);
    expect(found.findLatest).toHaveBeenCalledWith("round");
    expect(await setup().ledger.load()).toBeNull();
    expect(await setup({ on: true }).ledger.load()).toBeNull();
  });
});
