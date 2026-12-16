import * as feedRepo from "./feedRepo.js";
import * as groupRepo from "./groupRepo.js";
import * as settlementRepo from "./settlementRepo.js";

/** Everything the one write queue saves: a placed order, a cancel, a feed item, or a merge or split. */
export type Write = settlementRepo.Write | { feed: feedRepo.FeedWrite } | { group: groupRepo.GroupWrite };

export const save = (write: Write): Promise<void> =>
  "feed" in write ? feedRepo.saveFeed(write.feed) : "group" in write ? groupRepo.saveGroup(write.group) : settlementRepo.save(write);
