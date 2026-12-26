import { afterEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "./apiClient";

const UNREACHABLE = { status: 0, message: "Cannot reach the server. Check your connection." };
const answer = (status: number, body: string) =>
  vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response(body, { status })));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("apiClient", () => {
  it("posts credentials as JSON and returns the session", async () => {
    const fetch = answer(201, '{"token":"t1","teamName":"Bulls","role":"participant"}');
    vi.stubGlobal("fetch", fetch);
    const session = await apiClient.register({ teamName: "Bulls", pin: "123456", joinCode: "K7MP4QTX" });
    expect(session.token).toBe("t1");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toMatch(/\/api\/auth\/register$/);
    expect(init).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"teamName":"Bulls","pin":"123456","joinCode":"K7MP4QTX"}',
    });
  });

  it("posts the organizer's name and passphrase to the organizer route", async () => {
    const fetch = answer(200, '{"token":"t2","teamName":"Ops","role":"admin"}');
    vi.stubGlobal("fetch", fetch);
    const session = await apiClient.organizerLogin("Ops", "secret words");
    expect(session.role).toBe("admin");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toMatch(/\/api\/auth\/organizer$/);
    expect(init.body).toBe('{"name":"Ops","passphrase":"secret words"}');
  });

  it("escapes the name it asks about and sends the bearer token", async () => {
    const fetch = answer(200, "{}");
    vi.stubGlobal("fetch", fetch);
    await apiClient.nameStatus("A & B");
    await apiClient.companies("t1");
    expect(fetch.mock.calls[0]![0]).toMatch(/\/api\/auth\/name-status\?teamName=A%20%26%20B$/);
    expect(fetch.mock.calls[1]![1]).toMatchObject({ headers: { Authorization: "Bearer t1" } });
  });

  it("throws the server's own message with its status", async () => {
    vi.stubGlobal("fetch", answer(401, '{"error":"Wrong team name or PIN."}'));
    await expect(apiClient.login({ teamName: "Bulls", pin: "000000" })).rejects.toMatchObject({
      status: 401,
      message: "Wrong team name or PIN.",
    });
  });

  it("has a readable message for an error page that is not JSON", async () => {
    vi.stubGlobal("fetch", answer(502, "<html>Bad gateway</html>"));
    await expect(apiClient.companies("t1")).rejects.toMatchObject({
      status: 502,
      message: "Something went wrong. Try again.",
    });
  });

  it("counts a failed request, or a success that is not JSON, as unreachable", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    await expect(apiClient.companies("t1")).rejects.toMatchObject(UNREACHABLE);
    // A wifi login page answers 200 with HTML.
    vi.stubGlobal("fetch", answer(200, "<html>Sign in to wifi</html>"));
    await expect(apiClient.companies("t1")).rejects.toMatchObject(UNREACHABLE);
  });

  it("gives up on a request that hangs", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const request = expect(apiClient.companies("t1")).rejects.toMatchObject(UNREACHABLE);
    await vi.advanceTimersByTimeAsync(10_000);
    await request;
  });
});
