import { estimateTokens } from "../tokens.js";
import { count, isRecord, post, ProviderError, type AiProvider, type AskInput, type AskResult, type Fetch } from "./types.js";

/** Any service that speaks `POST {base}/chat/completions`. */
export class OpenAiCompatibleProvider implements AiProvider {
  readonly name = "dummy";

  constructor(
    private readonly config: { baseUrl: string; apiKey: string; model: string },
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async ask({ system, messages, maxTokens }: AskInput): Promise<AskResult> {
    const base = this.config.baseUrl.replace(/\/+$/, "");
    const data = await post(
      this.fetchFn,
      `${base}/chat/completions`,
      { authorization: `Bearer ${this.config.apiKey}` },
      { model: this.config.model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, ...messages] },
    );
    const choice = isRecord(data) && Array.isArray(data.choices) ? data.choices[0] : undefined;
    const text = isRecord(choice) && isRecord(choice.message) ? choice.message.content : undefined;
    if (typeof text !== "string" || text.trim() === "") throw new ProviderError("bad_reply", "The advisor sent an empty reply.");
    const usage = isRecord(data) && isRecord(data.usage) ? data.usage : {};
    const inputText = system + messages.map((message) => message.content).join("");
    return {
      text: text.trim(),
      inputTokens: count(usage.prompt_tokens) ?? estimateTokens(inputText),
      outputTokens: count(usage.completion_tokens) ?? estimateTokens(text),
    };
  }
}
