import { ErrorBoundary } from "./components/ErrorBoundary/ErrorBoundary";
import { AppRouter } from "./router";

export function App() {
  return (
    <ErrorBoundary>
      <AppRouter />
    </ErrorBoundary>
  );
}
