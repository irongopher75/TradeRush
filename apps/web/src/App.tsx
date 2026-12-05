import { useEffect, useState } from "react";
import { SOCKET_EVENTS, type EchoPayload } from "@trade-rush/shared";
import { socket } from "./lib/socketClient";

export function App() {
  const [status, setStatus] = useState<"idle" | "sent" | "received">("idle");
  const [roundTripMs, setRoundTripMs] = useState<number | null>(null);

  useEffect(() => {
    function onEcho(payload: EchoPayload) {
      setStatus("received");
      setRoundTripMs(Date.now() - payload.sentAt);
    }
    socket.on(SOCKET_EVENTS.ECHO, onEcho);
    return () => {
      socket.off(SOCKET_EVENTS.ECHO, onEcho);
    };
  }, []);

  function sendEcho() {
    setStatus("sent");
    setRoundTripMs(null);
    socket.emit(SOCKET_EVENTS.ECHO, { message: "ping", sentAt: Date.now() } satisfies EchoPayload);
  }

  return (
    <main>
      <h1>Trade Rush</h1>
      <button onClick={sendEcho}>Send echo</button>
      <p>Status: {status}</p>
      {roundTripMs !== null && <p>Round-trip: {roundTripMs}ms</p>}
    </main>
  );
}
