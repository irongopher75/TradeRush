import { createServer, type RequestListener, type Server } from "node:http";

/**
 * The HTTP server, listening before the database is touched. Until `serve` is called it answers
 * `/health` with "starting" and everything else with 503. A host that stops the old server only once
 * the new one has opened its port (Render) would otherwise wait on the database lock, which the old
 * server holds, and time out. The new server is not taking orders until `serve` is called.
 */
export function createStartingServer(port: number): { httpServer: Server; serve: (app: RequestListener) => void; listening: Promise<void> } {
  let app: RequestListener = (req, res) => {
    const health = req.url === "/health";
    res.writeHead(health ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify(health ? { status: "starting" } : { error: "The server is starting. Try again in a moment." }));
  };
  const httpServer = createServer((req, res) => app(req, res));
  const listening = new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, resolve);
  });
  return { httpServer, serve: (next) => void (app = next), listening };
}
