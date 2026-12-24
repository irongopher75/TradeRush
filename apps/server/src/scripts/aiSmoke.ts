import "dotenv/config";
import { AI_MODES, type AiMode } from "@trade-rush/shared";
import { providerFor } from "../ai/providers/index.js";

/** ai:smoke dummy|live: one real request with the configured keys; prints status, speed and the shape of the reply. */
const mode = process.argv[2] as AiMode | undefined;
if (!mode || mode === "off" || !AI_MODES.includes(mode)) {
  console.error("Usage: pnpm ai:smoke dummy|live");
  process.exit(1);
}
const provider = providerFor(mode, {
  dummyBaseUrl: process.env.AI_DUMMY_BASE_URL,
  dummyApiKey: process.env.AI_DUMMY_API_KEY,
  dummyModel: process.env.AI_DUMMY_MODEL,
  liveApiKey: process.env.AI_LIVE_API_KEY,
  liveModel: process.env.AI_LIVE_MODEL ?? "claude-haiku-5-5",
});
if (!provider) {
  console.error(`The ${mode} advisor is not set up: check the AI_* variables in .env.`);
  process.exit(1);
}
const started = Date.now();
try {
  const result = await provider.ask({
    system: "You are a test. Answer in one short sentence.",
    messages: [{ role: "user", content: "Say that the advisor is working." }],
    maxTokens: 60,
  });
  console.log(`OK in ${Date.now() - started} ms`);
  console.log(`Reply: ${result.text}`);
  console.log(`Tokens: ${result.inputTokens} in, ${result.outputTokens} out`);
} catch (error) {
  console.error(`FAILED after ${Date.now() - started} ms: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exit(1);
}
