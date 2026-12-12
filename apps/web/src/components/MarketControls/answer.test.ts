import { describe, expect, it } from "vitest";
import { ADMIN_LOST } from "../../lib/socketClient";
import { LOST, answerOf } from "./answer";

describe("answerOf", () => {
  it("shows the server's own words for a change", () => {
    expect(answerOf({ ok: true, done: "Margin trading is on." })).toEqual({
      tone: "done",
      text: "Margin trading is on.",
    });
  });

  it("words a success that carries no text, such as a posted item", () => {
    const item = { id: "i1", type: "news" as const, headline: "Rates cut", postedAt: 1 };
    expect(answerOf({ ok: true, item }, "Posted news.")).toEqual({ tone: "done", text: "Posted news." });
  });

  it("shows a refusal as the server wrote it", () => {
    expect(answerOf({ ok: false, error: "A break needs an open market." })).toEqual({
      tone: "refused",
      text: "A break needs an open market.",
    });
  });

  it("tells a lost answer apart from a refusal, and asks to check the state", () => {
    expect(answerOf({ ok: false, error: ADMIN_LOST })).toEqual({ tone: "lost", text: LOST });
    expect(LOST).toContain("could not be confirmed, check the state");
  });
});
