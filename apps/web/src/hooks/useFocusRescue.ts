import { useCallback, useRef } from "react";

/**
 * A ref for something that can leave the page. If it holds the focus as it goes, the element
 * `elsewhere` names gets it, so a keyboard or screen reader user is not dropped at the top.
 */
export function useFocusRescue(elsewhere: () => HTMLElement | null) {
  const held = useRef<HTMLElement | null>(null);
  const target = useRef(elsewhere);
  target.current = elsewhere;

  // React lets go of a ref before it takes the element off the page, so the focus is still there.
  return useCallback((element: HTMLElement | null) => {
    if (!element && held.current?.contains(document.activeElement)) target.current()?.focus();
    held.current = element;
  }, []);
}
