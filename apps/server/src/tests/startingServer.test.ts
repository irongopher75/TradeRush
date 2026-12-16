import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { createStartingServer } from "../startingServer.js";

describe("createStartingServer", () => {
  const { httpServer, serve, listening } = createStartingServer(0);
  afterAll(() => void httpServer.close());

  it("answers health while starting and refuses everything else with 503", async () => {
    await listening;
    const url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
    const health = await fetch(`${url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "starting" });
    const other = await fetch(`${url}/api/companies`);
    expect(other.status).toBe(503);

    serve((_req, res) => void res.end("ready"));
    expect(await (await fetch(`${url}/api/companies`)).text()).toBe("ready");
  });
});
