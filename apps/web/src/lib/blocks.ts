/** The most blocks one column of the order book grows to. */
export const MAX_BLOCKS = 8;

/** How many shares one block stands for: the smallest round number that fits the longest queue in a column. */
export function blockSize(longest: number): number {
  for (let scale = 1; ; scale *= 10) {
    const step = [1, 2, 5].find((each) => each * scale * MAX_BLOCKS >= longest);
    if (step) return step * scale;
  }
}

/** Part of a block is drawn as a whole one, so nothing waiting is out of sight. */
export const blocksFor = (shares: number, size: number): number => Math.ceil(shares / size);
