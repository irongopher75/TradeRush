import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./src/tests/testDatabase.js";

const url = testDatabaseUrl(process.env);

export default defineConfig({
  // Set before any test loads `.env`, which never overrides a variable already set.
  test: { env: { DATABASE_URL: url, DIRECT_URL: url } },
});
