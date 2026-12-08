import type { Session } from "@trade-rush/shared";
import { createStore } from "./createStore";

const KEY = "trade-rush.session";

// Storage can be unavailable or hold junk. The app then works, but a reload logs out.
function restore(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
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
