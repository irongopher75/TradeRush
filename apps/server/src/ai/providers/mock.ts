import { estimateTokens } from "../tokens.js";
import type { AiProvider, AskInput, AskResult } from "./types.js";

/** No network: a fixed reply with estimated usage. For tests and for trying the screen out. */
export class MockProvider implements AiProvider {
  readonly name = "mock";

  constructor(private readonly reply = "Mock advisor: spread your risk across sectors and watch the news before a big trade.") {}

  async ask({ system, messages }: AskInput): Promise<AskResult> {
    const inputText = system + messages.map((message) => message.content).join("");
    return { text: this.reply, inputTokens: estimateTokens(inputText), outputTokens: estimateTokens(this.reply) };
  }
}
