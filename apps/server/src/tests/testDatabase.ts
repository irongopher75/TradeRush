/** The database in docker-compose.yml. */
export const LOCAL_TEST_DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/trade_rush";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLocal(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { hostname, searchParams } = new URL(url);
  // A `host` or `hostaddr` parameter would send the connection elsewhere.
  return LOCAL_HOSTS.has(hostname) && !searchParams.has("host") && !searchParams.has("hostaddr");
}

/**
 * The database the tests write to: TEST_DATABASE_URL, else the local compose one. DATABASE_URL is
 * never used, so test rows cannot reach the database the app is configured for.
 */
export function testDatabaseUrl(env: Record<string, string | undefined>): string {
  const url = env.TEST_DATABASE_URL || LOCAL_TEST_DATABASE_URL;
  if (env.ALLOW_REMOTE_TEST_DATABASE !== "1" && !isLocal(url)) {
    throw new Error(
      "TEST_DATABASE_URL is not a database on this machine. Set ALLOW_REMOTE_TEST_DATABASE=1 to run the tests against it anyway.",
    );
  }
  return url;
}
