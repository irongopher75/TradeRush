import { useEffect, useState } from "react";
import { TEAM_NAME_MIN, type NameStatus } from "@trade-rush/shared";
import { apiClient, type ApiError } from "../lib/apiClient";

const CHECK_DELAY_MS = 400;

interface Answer {
  name: string;
  status?: NameStatus;
  error?: ApiError;
}

/** Whether a team name is free, asked once typing stops. An answer only counts for its own name. */
export function useNameStatus(name: string) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (name.length < TEAM_NAME_MIN) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const status = await apiClient.nameStatus(name);
        if (current) setAnswer({ name, status });
      } catch (error) {
        if (current) setAnswer({ name, error: error as ApiError });
      }
    }, CHECK_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [name, attempt]);

  const fresh = answer?.name === name ? answer : null;
  return {
    checking: name.length >= TEAM_NAME_MIN && !fresh,
    status: fresh?.status,
    error: fresh?.error,
    markTaken: () => setAnswer({ name, status: { taken: true, registrationOpen: true } }),
    recheck: () => {
      setAnswer(null);
      setAttempt((count) => count + 1);
    },
  };
}
