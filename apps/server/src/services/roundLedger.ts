import { randomUUID } from "node:crypto";
import * as feedRepo from "../db/repositories/feedRepo.js";
import type { Write } from "../db/repositories/saveWrite.js";
import type { SavedRound } from "./roundService.js";
import type { WriteQueue } from "./writeQueue.js";

/**
 * The round's saved state: one `round` ledger event per save, through the one write queue, so it is
 * saved in order with the break it belongs to. The latest is read back by time then id, so the ids
 * sort in the order they were made, also within one millisecond.
 */
export function roundLedger(writes: Pick<WriteQueue<Write>, "push">, findLatest = feedRepo.findLatest) {
  let made = 0;
  return {
    async save(event: SavedRound): Promise<void> {
      const postedAt = Date.now();
      const id = `round-${String(postedAt).padStart(15, "0")}-${String((made += 1)).padStart(6, "0")}-${randomUUID()}`;
      writes.push({ feed: { item: { id, type: "round", postedAt, details: { ...event } }, credits: [] } });
    },
    async load(): Promise<SavedRound | null> {
      const saved = await findLatest("round");
      return saved && typeof saved.phase === "string" && typeof saved.stepIndex === "number" ? (saved as unknown as SavedRound) : null;
    },
  };
}
