import type { Server, Socket } from "socket.io";
import type { ClientToServerEvents, ServerToClientEvents } from "@trade-rush/shared";

export type MarketServer = Server<ClientToServerEvents, ServerToClientEvents>;
export type MarketSocket = Socket<ClientToServerEvents, ServerToClientEvents>;
