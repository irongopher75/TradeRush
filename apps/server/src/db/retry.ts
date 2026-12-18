const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `attempt` until it succeeds, waiting `delayMs` between failures, and throws the last error
 * after `tries` failures. For the database being briefly out of reach as the server starts; not for
 * anything that changes data, which must never run twice.
 */
export async function retry<T>(
  attempt: () => Promise<T>,
  { tries = 15, delayMs = 2000, label = "The database" }: { tries?: number; delayMs?: number; label?: string } = {},
): Promise<T> {
  for (let failed = 1; ; failed++) {
    try {
      return await attempt();
    } catch (error) {
      if (failed >= tries) throw error;
      // Only the kind of error: a connection error can carry the connection string.
      console.warn(`${label} is not reachable (${(error as Error).name}), try ${failed} of ${tries}. Trying again.`);
      await sleep(delayMs);
    }
  }
}
