import { describe, expect, it } from "vitest";
import { LOCAL_TEST_DATABASE_URL, testDatabaseUrl } from "./testDatabase.js";

const REMOTE = "postgresql://user:secret@db.example.com:5432/postgres";

describe("testDatabaseUrl", () => {
  it("is the local compose database unless told otherwise, whatever DATABASE_URL says", () => {
    expect(testDatabaseUrl({ DATABASE_URL: REMOTE, DIRECT_URL: REMOTE })).toBe(LOCAL_TEST_DATABASE_URL);
  });

  it("takes another local database from TEST_DATABASE_URL", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      const url = `postgresql://postgres:postgres@${host}:5433/other`;
      expect(testDatabaseUrl({ TEST_DATABASE_URL: url })).toBe(url);
    }
  });

  it("refuses a database that is not on this machine, without printing its URL", () => {
    for (const url of [REMOTE, "postgresql://postgres@localhost/x?host=db.example.com", "postgresql://postgres@localhost/x?hostaddr=203.0.113.1", "not a url"]) {
      expect(() => testDatabaseUrl({ TEST_DATABASE_URL: url })).toThrow(/ALLOW_REMOTE_TEST_DATABASE/);
      expect(() => testDatabaseUrl({ TEST_DATABASE_URL: url })).not.toThrow(/secret|example\.com/);
    }
  });

  it("allows a remote database only when explicitly overridden", () => {
    expect(testDatabaseUrl({ TEST_DATABASE_URL: REMOTE, ALLOW_REMOTE_TEST_DATABASE: "1" })).toBe(REMOTE);
  });
});
