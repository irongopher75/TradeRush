import * as feedRepo from "./feedRepo.js";
import * as settlementRepo from "./settlementRepo.js";

/** Everything the one write queue saves: a placed order, a cancel, or a feed item. */
export type Write = settlementRepo.Write | { feed: feedRepo.FeedWrite };

export const save = (write: Write): Promise<void> => ("feed" in write ? feedRepo.saveFeed(write.feed) : settlementRepo.save(write));
