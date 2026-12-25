import * as feedRepo from "./feedRepo.js";
import * as groupRepo from "./groupRepo.js";
import * as restartRepo from "./restartRepo.js";
import * as settlementRepo from "./settlementRepo.js";

/** Everything the one write queue saves: a placed order, a cancel, a feed item, a merge or split, or a restart. */
export type Write =
  | settlementRepo.Write
  | { feed: feedRepo.FeedWrite }
  | { group: groupRepo.GroupWrite }
  | { restart: restartRepo.RestartWrite };

export function save(write: Write): Promise<void> {
  if ("feed" in write) return feedRepo.saveFeed(write.feed);
  if ("group" in write) return groupRepo.saveGroup(write.group);
  return "restart" in write ? restartRepo.saveRestart(write.restart) : settlementRepo.save(write);
}

/** Orders and cancels only: those waiting together are saved as one statement, at most this many. */
export const batch = {
  size: 50,
  joins: (write: Write): boolean => "placed" in write || "cancelled" in write,
  write: (writes: Write[]): Promise<void> => settlementRepo.saveBatch(writes as settlementRepo.Write[]),
};
