import { describe, expect, it } from "vitest";
import { FEED_BODY_MAX, FEED_HEADLINE_MAX } from "@trade-rush/shared";
import { FeedRejected, parsePost } from "./news.js";

const STOCKS = new Set(["s1", "s2"]);
const valid = { requestId: "r-1", headline: "Nexora wins a contract" };

describe("parsePost", () => {
  it("trims the text and keeps only the fields given", () => {
    expect(parsePost({ ...valid, headline: "  Up  ", body: "\n Details \t" }, STOCKS)).toEqual({
      requestId: "r-1",
      headline: "Up",
      body: "Details",
    });
    expect(parsePost({ ...valid, stockId: "s2" }, STOCKS)).toEqual({ ...valid, stockId: "s2" });
    expect(Object.keys(parsePost(valid, STOCKS)).sort()).toEqual(["headline", "requestId"]);
  });

  it("keeps plain text exactly as typed, tags included", () => {
    const headline = "<b>x</b> & <script>y</script>";
    expect(parsePost({ ...valid, headline }, STOCKS).headline).toBe(headline);
  });

  it("accepts text at the length limits", () => {
    const headline = "h".repeat(FEED_HEADLINE_MAX);
    const body = "b".repeat(FEED_BODY_MAX);
    expect(parsePost({ ...valid, headline, body }, STOCKS)).toMatchObject({ headline, body });
    expect(parsePost({ ...valid, requestId: "r".repeat(64) }, STOCKS).requestId).toHaveLength(64);
  });

  it.each([
    ["no payload", null],
    ["a string payload", "headline"],
    ["an array payload", [valid]],
    ["no request id", { headline: "h" }],
    ["a numeric request id", { ...valid, requestId: 7 }],
    ["an empty request id", { ...valid, requestId: "" }],
    ["a request id over 64 characters", { ...valid, requestId: "r".repeat(65) }],
    ["no headline", { requestId: "r" }],
    ["a blank headline", { ...valid, headline: "   " }],
    ["a headline over the limit", { ...valid, headline: "h".repeat(FEED_HEADLINE_MAX + 1) }],
    ["a non-string headline", { ...valid, headline: 5 }],
    ["a blank body", { ...valid, body: " " }],
    ["a body over the limit", { ...valid, body: "b".repeat(FEED_BODY_MAX + 1) }],
    ["a non-string body", { ...valid, body: { text: "b" } }],
    ["a null body", { ...valid, body: null }],
    ["an unknown company", { ...valid, stockId: "s9" }],
    ["a non-string company", { ...valid, stockId: 1 }],
  ])("refuses %s", (_case, payload) => {
    expect(() => parsePost(payload, STOCKS)).toThrow(FeedRejected);
  });

  it("says what was wrong", () => {
    expect(() => parsePost({ ...valid, headline: "" }, STOCKS)).toThrow(
      `Write a headline of 1 to ${FEED_HEADLINE_MAX} characters.`,
    );
    expect(() => parsePost({ ...valid, stockId: "s9" }, STOCKS)).toThrow("No such company.");
  });
});
