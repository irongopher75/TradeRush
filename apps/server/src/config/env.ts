import "dotenv/config";

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

function jwtSecret(): string {
  const value = process.env.JWT_SECRET;
  if (!value) {
    throw new Error("Missing required env var: JWT_SECRET");
  }
  if (process.env.NODE_ENV === "production" && value === "change-me") {
    throw new Error("JWT_SECRET is still the example value. Set a real secret.");
  }
  return value;
}

function flag(name: string): boolean {
  const value = process.env[name] ?? "false";
  if (value !== "true" && value !== "false") throw new Error(`${name} must be "true" or "false", not "${value}".`);
  return value === "true";
}

function positive(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a number above 0.`);
  return value;
}

export const env = {
  nodeEnv: required("NODE_ENV", "development"),
  port: Number(required("PORT", "4000")),
  corsOrigin: required("CORS_ORIGIN", "http://localhost:5173"),
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: jwtSecret(),
  /** Lets an organizer open a feature early and run the clock faster. Never on for the live event. */
  roundOverrideEnabled: flag("ROUND_OVERRIDE_ENABLED"),
  roundTimeScale: positive("ROUND_TIME_SCALE", 1),
  /** The AI advisor. The keys stay on the server; none of this reaches the browser. */
  ai: {
    dummyBaseUrl: process.env.AI_DUMMY_BASE_URL,
    dummyApiKey: process.env.AI_DUMMY_API_KEY,
    dummyModel: process.env.AI_DUMMY_MODEL,
    liveApiKey: process.env.AI_LIVE_API_KEY,
    liveModel: process.env.AI_LIVE_MODEL ?? "claude-haiku-5-5",
    /** Tokens all teams together may spend in the event. */
    eventTokenCap: positive("AI_EVENT_TOKEN_CAP", 2_000_000),
  },
};
