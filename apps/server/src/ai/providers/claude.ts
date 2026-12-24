import { estimateTokens } from "../tokens.js";
import { count, isRecord, post, ProviderError, type AiProvider, type AskInput, type AskResult, type Fetch } from "./types.js";

const URL = "https://api.anthropic.com/v1/messages";
const VERSION = "2023-06-01";

/** Anthropic Messages API through plain fetch, so there is no new dependency. */
export class ClaudeProvider implements AiProvider {
  readonly name = "live";

  constructor(
    private readonly config: { apiKey: string; model: string },
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async ask({ system, messages, maxTokens }: AskInput): Promise<AskResult> {
    const data = await post(
      this.fetchFn,
      URL,
      { "x-api-key": this.config.apiKey, "anthropic-version": VERSION },
      { model: this.config.model, max_tokens: maxTokens, system, messages },
    );
    const blocks = isRecord(data) && Array.isArray(data.content) ? data.content : [];
    const text = blocks
      .map((block) => (isRecord(block) && block.type === "text" && typeof block.text === "string" ? block.text : ""))
      .join("")
      .trim();
    if (text === "") throw new ProviderError("bad_reply", "The advisor sent an empty reply.");
    const usage = isRecord(data) && isRecord(data.usage) ? data.usage : {};
    const inputText = system + messages.map((message) => message.content).join("");
    return {
      text,
      inputTokens: count(usage.input_tokens) ?? estimateTokens(inputText),
      outputTokens: count(usage.output_tokens) ?? estimateTokens(text),
    };
  }
}
