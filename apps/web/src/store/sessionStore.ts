import type { Role, Session } from "@trade-rush/shared";
import { createStore } from "./createStore";

const KEY = "trade-rush.session";
const ROLES: readonly Role[] = ["participant", "bank", "regulator", "bigscreen", "admin"];

function isSession(value: unknown): value is Session {
  const { token, teamName, role } = (value ?? {}) as Record<string, unknown>;
  return typeof token === "string" && typeof teamName === "string" && ROLES.includes(role as Role);
}

// Storage can be unavailable or hold junk. The app then works, but a reload logs out.
function restore(): Session | null {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return isSession(stored) ? stored : null;
  } catch {
    return null;
  }
}

export const sessionStore = createStore<Session | null>(restore());

sessionStore.subscribe(() => {
  const session = sessionStore.get();
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify(session));
    else localStorage.removeItem(KEY);
  } catch (error) {
    console.warn("Could not save the session:", error);
  }
});

export const logout = () => sessionStore.set(() => null);

/** Why the last session ended, for the login screen to show once; null when there is nothing to say. */
export const logoutNotice = createStore<string | null>(null);

/** Ends the session and tells the login screen why. */
export function logoutWithNotice(notice: string): void {
  logoutNotice.set(() => notice);
  logout();
}
