import { act } from "@testing-library/react";
import { vi } from "vitest";

/** jsdom has no IntersectionObserver. This one reports only what a test tells it to. */
export function stubIntersection() {
  const observers = new Set<{ callback: IntersectionObserverCallback; targets: Set<Element> }>();
  class FakeObserver {
    private entry = {
      callback: (() => {}) as IntersectionObserverCallback,
      targets: new Set<Element>(),
    };
    constructor(callback: IntersectionObserverCallback) {
      this.entry.callback = callback;
      observers.add(this.entry);
    }
    observe(target: Element) {
      this.entry.targets.add(target);
    }
    unobserve(target: Element) {
      this.entry.targets.delete(target);
    }
    disconnect() {
      observers.delete(this.entry);
    }
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal("IntersectionObserver", FakeObserver);

  /** Shows every observed element with this much of it in view, as a fraction. */
  return (ratio: number) =>
    act(() => {
      observers.forEach(({ callback, targets }) =>
        callback(
          [...targets].map(
            (target) =>
              ({
                target,
                intersectionRatio: ratio,
                intersectionRect: { height: 0 } as DOMRectReadOnly,
                isIntersecting: ratio > 0,
              }) as IntersectionObserverEntry,
          ),
          {} as IntersectionObserver,
        ),
      );
    });
}
