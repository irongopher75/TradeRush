/** A cautious guess of how many tokens a text costs, for when a provider reports no usage. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3);
}
