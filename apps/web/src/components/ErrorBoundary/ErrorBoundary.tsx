import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, Card } from "@trade-rush/ui";
import styles from "./ErrorBoundary.module.css";

/**
 * Keeps a fault in one screen from leaving a blank page: it says so and offers a reload, which
 * signs back in from the stored session. Money and orders are held by the server, not here.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, { componentStack }: ErrorInfo) {
    console.error("The screen failed:", error, componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className={styles.page}>
        <Card title="This screen stopped working">
          <p role="alert">
            Your cash, shares and orders are kept by the server. Reload to carry on.
          </p>
          <Button variant="primary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </Card>
      </main>
    );
  }
}
