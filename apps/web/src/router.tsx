import { lazy, Suspense } from "react";
import { Card } from "@trade-rush/ui";
import { useStore } from "./store/createStore";
import { sessionStore } from "./store/sessionStore";
import { LoginView } from "./views/LoginView/LoginView";
import { ParticipantView } from "./views/ParticipantView/ParticipantView";

// Fetched only when an organizer signs in: participants never download the console.
const OrganizerView = lazy(() =>
  import("./views/OrganizerView/OrganizerView").then((module) => ({
    default: module.OrganizerView,
  })),
);

/** One page per session state; there are no addresses to route between yet. */
export function AppRouter() {
  const session = useStore(sessionStore, (state) => state);
  if (!session) return <LoginView />;
  if (session.role !== "admin") return <ParticipantView session={session} />;
  return (
    <Suspense
      fallback={
        <main aria-busy="true">
          <Card title="Organizer console">
            <p>Loading the console.</p>
          </Card>
        </main>
      }
    >
      <OrganizerView />
    </Suspense>
  );
}
