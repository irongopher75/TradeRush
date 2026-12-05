import { createServer } from "node:http";
import express from "express";
import { Server } from "socket.io";
import { SOCKET_EVENTS, type EchoPayload } from "@trade-rush/shared";
import { env } from "./config/env.js";

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: env.corsOrigin },
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

io.on("connection", (socket) => {
  socket.on(SOCKET_EVENTS.ECHO, (payload: EchoPayload) => {
    socket.emit(SOCKET_EVENTS.ECHO, payload);
  });
});

httpServer.listen(env.port, () => {
  console.log(`server listening on :${env.port}`);
});
