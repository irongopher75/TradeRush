export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AskInput {
  system: string;
  messages: ChatMessage[];
  maxTokens: number;
}

export interface AskResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface AiProvider {
  readonly name: string;
  ask(input: AskInput): Promise<AskResult>;
}

export type ProviderFailure = "rate_limited" | "unavailable" | "bad_reply" | "timeout" | "rejected";

/** A provider call that failed. The message is safe to show; it never holds a key or a response body. */
export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderFailure,
    message: string,
  ) {
    super(message);
  }
}

export const PROVIDER_TIMEOUT_MS = 30_000;

export type Fetch = typeof fetch;

/**
 * One request with a timeout, and one more try after a network failure only (never after an answer,
 * so a reply that was produced is never paid for twice). A status is mapped by `mapStatus`.
 */
export async function post(
  fetchFn: Fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs = PROVIDER_TIMEOUT_MS,
): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchFn(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (response.status === 429) throw new ProviderError("rate_limited", "The advisor is busy. Try again in a moment.");
      if (response.status >= 500) throw new ProviderError("unavailable", "The advisor is not available right now.");
      if (response.status >= 400) throw new ProviderError("rejected", "The advisor could not take this request.");
      try {
        return await response.json();
      } catch {
        throw new ProviderError("bad_reply", "The advisor sent a reply that could not be read.");
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      lastError = error;
      if (controller.signal.aborted) throw new ProviderError("timeout", "The advisor took too long to answer.");
    } finally {
      clearTimeout(timer);
    }
  }
  void lastError;
  throw new ProviderError("unavailable", "The advisor could not be reached.");
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
