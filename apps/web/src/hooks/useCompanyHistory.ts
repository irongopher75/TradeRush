import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { sessionStore } from "../store/sessionStore";

/** The company whose history entry the browser is on, if it is on one. */
const entryCompany = (): string | null =>
  (window.history.state as { company?: string } | null)?.company ?? null;

/**
 * Which company is picked, and whether it has taken over from the list, as it does on a narrow
 * screen. Opening it there adds a history entry, so the browser's own Back returns to the list.
 * `onList` is called on each return, with the list back on the page.
 */
export function useCompanyHistory(onList: () => void) {
  const [pickedId, setPickedId] = useState(entryCompany);
  const [detail, setDetail] = useState(() => entryCompany() !== null);
  /** Set while the browser is on its way back. */
  const leaving = useRef(false);

  function showList() {
    flushSync(() => setDetail(false));
    onList();
  }

  useEffect(() => {
    function follow() {
      leaving.current = false;
      const company = entryCompany();
      if (company === null) return showList();
      setPickedId(company);
      setDetail(true);
    }
    window.addEventListener("popstate", follow);
    return () => {
      window.removeEventListener("popstate", follow);
      // Logged out from a company: its entry goes too, or one press of Back would do nothing.
      if (!sessionStore.get() && entryCompany() !== null) window.history.back();
    };
  }, []);

  return {
    pickedId,
    detail,
    /** `takesOver` says the company replaces the list. Nothing is added to history otherwise. */
    open(id: string, takesOver: boolean) {
      flushSync(() => {
        setPickedId(id);
        setDetail(true);
      });
      if (entryCompany() !== null) window.history.replaceState({ company: id }, "");
      else if (takesOver) window.history.pushState({ company: id }, "");
    },
    close() {
      if (entryCompany() === null) return showList();
      // A second tap before the browser has moved would take it out of the app.
      if (leaving.current) return;
      leaving.current = true;
      window.history.back();
    },
    /** Holds the company on screen, whatever the width becomes. */
    keep: () => setDetail(true),
  };
}
