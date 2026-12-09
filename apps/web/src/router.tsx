import { useStore } from "./store/createStore";
import { sessionStore } from "./store/sessionStore";
import { LoginView } from "./views/LoginView/LoginView";
import { ParticipantView } from "./views/ParticipantView/ParticipantView";

/** One page per session state; there are no addresses to route between yet. */
export function AppRouter() {
  const session = useStore(sessionStore, (state) => state);
  return session ? <ParticipantView session={session} /> : <LoginView />;
}
