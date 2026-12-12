import { useEffect, useState } from "react";
import type { Company } from "@trade-rush/shared";
import { ApiError, apiClient } from "../../lib/apiClient";
import { logout } from "../../store/sessionStore";

/** The companies, which never change during the event, loaded once; `retry` loads them again after a failure. */
export function useCompanies(token: string | undefined): {
  companies: Company[] | null;
  error: string | null;
  retry: () => void;
} {
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) return;
    // Cleared on leaving, so a late reply cannot touch the next session.
    let active = true;
    setError(null);
    apiClient.companies(token).then(
      (loaded) => active && setCompanies(loaded),
      (failure: Error) => {
        if (!active) return;
        if (failure instanceof ApiError && failure.status === 401) logout();
        else setError(failure.message);
      },
    );
    return () => {
      active = false;
    };
  }, [token, attempt]);

  return { companies, error, retry: () => setAttempt((count) => count + 1) };
}
