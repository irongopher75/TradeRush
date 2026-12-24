import type { AiMode } from "@trade-rush/shared";
import { ClaudeProvider } from "./claude.js";
import { OpenAiCompatibleProvider } from "./openaiCompatible.js";
import type { AiProvider } from "./types.js";

export interface ProviderConfig {
  dummyBaseUrl?: string | undefined;
  dummyApiKey?: string | undefined;
  dummyModel?: string | undefined;
  liveApiKey?: string | undefined;
  liveModel: string;
}

/** The provider for a mode, or undefined when that mode is off or not set up in the environment. */
export function providerFor(mode: AiMode, config: ProviderConfig): AiProvider | undefined {
  if (mode === "dummy" && config.dummyBaseUrl && config.dummyApiKey && config.dummyModel) {
    return new OpenAiCompatibleProvider({ baseUrl: config.dummyBaseUrl, apiKey: config.dummyApiKey, model: config.dummyModel });
  }
  if (mode === "live" && config.liveApiKey) {
    return new ClaudeProvider({ apiKey: config.liveApiKey, model: config.liveModel });
  }
  return undefined;
}
