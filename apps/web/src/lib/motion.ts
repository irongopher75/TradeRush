/** How long a flash lasts: the same as `--time-flash` in tokens.css. */
export const FLASH_MS = 800;

export const prefersReducedMotion = (): boolean =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
