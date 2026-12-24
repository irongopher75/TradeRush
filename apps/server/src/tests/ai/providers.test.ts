import { describe, expect, it, vi } from "vitest";
import { ClaudeProvider } from "../../ai/providers/claude.js";
import { MockProvider } from "../../ai/providers/mock.js";
import { OpenAiCompatibleProvider } from "../../ai/providers/openaiCompatible.js";
import { providerFor } from "../../ai/providers/index.js";
import { ProviderError } from "../../ai/providers/types.js";

const input = { system: "sys", messages: [{ role: "user" as const, content: "hello there" }], maxTokens: 50 };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fetchOf = (...responses: (Response | Error)[]) => {
  const fn = vi.fn(async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next ?? json(500, {});
  });
  return fn as unknown as typeof fetch & ReturnType<typeof vi.fn>;
};

describe("OpenAI-compatible adapter", () => {
  const config = { baseUrl: "https://x.test/v1/", apiKey: "k", model: "m" };

  it("sends the chat-completions request and reads text and usage", async () => {
    const fetchFn = fetchOf(json(200, { choices: [{ message: { content: " Hi " } }], usage: { prompt_tokens: 11, completion_tokens: 3 } }));
    const result = await new OpenAiCompatibleProvider(config, fetchFn).ask(input);
    expect(result).toEqual({ text: "Hi", inputTokens: 11, outputTokens: 3 });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://x.test/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer k");
    expect(JSON.parse(init.body as string)).toMatchObject({ model: "m", max_tokens: 50, messages: [{ role: "system", content: "sys" }, { role: "user", content: "hello there" }] });
  });

  it("estimates usage when the provider reports none", async () => {
    const fetchFn = fetchOf(json(200, { choices: [{ message: { content: "abcdef" } }] }));
    const result = await new OpenAiCompatibleProvider(config, fetchFn).ask(input);
    expect(result.outputTokens).toBe(2);
    expect(result.inputTokens).toBe(Math.ceil("syshello there".length / 3));
  });

  it("maps failures", async () => {
    const kind = async (response: Response | Error) =>
      new OpenAiCompatibleProvider(config, fetchOf(response)).ask(input).catch((error: ProviderError) => error.kind);
    expect(await kind(json(429, {}))).toBe("rate_limited");
    expect(await kind(json(503, {}))).toBe("unavailable");
    expect(await kind(json(401, {}))).toBe("rejected");
    expect(await kind(json(200, { choices: [] }))).toBe("bad_reply");
    expect(await kind(new Response("not json", { status: 200 }))).toBe("bad_reply");
  });

  it("retries a network failure once, and never retries an answer", async () => {
    const ok = json(200, { choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const retried = fetchOf(new TypeError("fetch failed"), ok);
    await new OpenAiCompatibleProvider(config, retried).ask(input);
    expect(retried).toHaveBeenCalledTimes(2);
    const refused = fetchOf(json(500, {}), ok);
    await expect(new OpenAiCompatibleProvider(config, refused).ask(input)).rejects.toBeInstanceOf(ProviderError);
    expect(refused).toHaveBeenCalledTimes(1);
    const down = fetchOf(new TypeError("a"), new TypeError("b"));
    await expect(new OpenAiCompatibleProvider(config, down).ask(input)).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("never puts the key in an error", async () => {
    const error = await new OpenAiCompatibleProvider({ ...config, apiKey: "SECRET-KEY" }, fetchOf(json(401, { error: "SECRET-KEY" }))).ask(input).catch((e: Error) => e);
    expect((error as Error).message).not.toContain("SECRET-KEY");
  });
});

describe("Claude adapter", () => {
  it("sends the Messages API request and reads text blocks and usage", async () => {
    const fetchFn = fetchOf(json(200, { content: [{ type: "text", text: "A" }, { type: "text", text: "B" }], usage: { input_tokens: 20, output_tokens: 5 } }));
    const result = await new ClaudeProvider({ apiKey: "key", model: "claude-haiku-5-5" }, fetchFn).ask(input);
    expect(result).toEqual({ text: "AB", inputTokens: 20, outputTokens: 5 });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init.headers).toMatchObject({ "x-api-key": "key", "anthropic-version": "2023-06-01" });
    expect(JSON.parse(init.body as string)).toEqual({ model: "claude-haiku-5-5", max_tokens: 50, system: "sys", messages: input.messages });
  });

  it("rejects a reply with no text", async () => {
    const fetchFn = fetchOf(json(200, { content: [{ type: "tool_use" }] }));
    await expect(new ClaudeProvider({ apiKey: "k", model: "m" }, fetchFn).ask(input)).rejects.toMatchObject({ kind: "bad_reply" });
  });
});

describe("provider selection", () => {
  const config = { dummyBaseUrl: "https://x.test", dummyApiKey: "k", dummyModel: "m", liveApiKey: "l", liveModel: "claude-haiku-5-5" };
  it("returns the adapter for a mode that is set up", () => {
    expect(providerFor("dummy", config)?.name).toBe("dummy");
    expect(providerFor("live", config)?.name).toBe("live");
    expect(providerFor("off", config)).toBeUndefined();
  });
  it("returns nothing for a mode that is not set up", () => {
    expect(providerFor("dummy", { liveModel: "m" })).toBeUndefined();
    expect(providerFor("live", { liveModel: "m" })).toBeUndefined();
  });
  it("mock needs no network", async () => {
    expect((await new MockProvider("r").ask(input)).text).toBe("r");
  });
});
