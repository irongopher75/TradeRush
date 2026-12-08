import type { Session } from "@trade-rush/shared";
import { Button } from "@trade-rush/ui";
import { useSocket } from "../../hooks/useSocket";
import { logout } from "../../store/sessionStore";
import styles from "./ParticipantView.module.css";

/** The shell that holds the live connection. The trading screen replaces its contents. */
export function ParticipantView({ session }: { session: Session }) {
  useSocket(session.token);
  return (
    <main className={styles.page}>
      <h1 className={styles.name}>{session.teamName}</h1>
      <Button variant="secondary" onClick={logout}>
        Log out
      </Button>
    </main>
  );
}
