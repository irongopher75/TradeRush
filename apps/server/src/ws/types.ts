import type { Server, Socket } from "socket.io";
import type { ClientToServerEvents, ServerToClientEvents, TokenClaims } from "@trade-rush/shared";

/** Socket data is the verified token's claims, set during the handshake. */
export type MarketServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  TokenClaims
>;
export type MarketSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  TokenClaims
>;
