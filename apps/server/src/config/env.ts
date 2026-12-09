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

export const env = {
  nodeEnv: required("NODE_ENV", "development"),
  port: Number(required("PORT", "4000")),
  corsOrigin: required("CORS_ORIGIN", "http://localhost:5173"),
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: jwtSecret(),
};
