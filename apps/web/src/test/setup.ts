import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// jsdom has no canvas: every test gets the stand-in, which keeps what each chart was given.
vi.mock("lightweight-charts", () => import("./lightweightCharts"));

// The front page draws its order book on a canvas; `bookView.test.ts` gives it one to draw on.
HTMLCanvasElement.prototype.getContext = () => null;

// Newer Node has its own, unusable `localStorage` global, which hides jsdom's.
const { jsdom } = globalThis as unknown as { jsdom: { window: Window } };
Object.defineProperty(globalThis, "localStorage", {
  value: jsdom.window.localStorage,
  configurable: true,
});

// jsdom has the <dialog> element but not its methods. As in a browser, `close` is heard later.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  if (!this.open) return;
  this.open = false;
  queueMicrotask(() => this.dispatchEvent(new Event("close")));
};

afterEach(cleanup);

// jsdom has no IntersectionObserver. This one never reports; `stubIntersection` gives one that does.
globalThis.IntersectionObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
} as unknown as typeof IntersectionObserver;
