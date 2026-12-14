import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FEED_BODY_MAX, FEED_HEADLINE_MAX, type AdminResult, type Company, type FeedItem } from "@trade-rush/shared";
import { ADMIN_LOST } from "../../lib/socketClient";
import { FeedComposer, postProblem, toPerShare, type FeedComposerProps } from "./FeedComposer";

const company = (id: string, symbol: string, name: string): Company => ({
  id,
  symbol,
  name,
  sector: "Technology",
  risk: "high",
  profile: "",
  openingPrice: 100,
});
const companies = [company("s1", "NEXO", "Nexora"), company("s2", "APEX", "Apex")];
const item: FeedItem = { id: "i1", type: "news", headline: "Rates cut", postedAt: 1 };
const posted = () => Promise.resolve<AdminResult>({ ok: true, item });
const preview = { holders: 12, shares: 240, total: 480, shorts: 0, charged: 0 };
const never = () => new Promise<AdminResult>(() => {});

function setup(props: Partial<FeedComposerProps> = {}, answer: (event: string, payload: unknown) => Promise<AdminResult> = posted) {
  const send = vi.fn(answer) as unknown as FeedComposerProps["send"] & ReturnType<typeof vi.fn>;
  const onRetry = vi.fn();
  const all: FeedComposerProps = { companies, error: null, connected: true, onRetry, ...props, send };
  const view = render(<FeedComposer {...all} />);
  return { send, onRetry, rerender: (next: Partial<FeedComposerProps>) => view.rerender(<FeedComposer {...all} {...next} />) };
}

/** Previews, then pays: the second call answers like the server does for a paid dividend. */
const dividendServer = (event: string, payload: unknown) =>
  Promise.resolve<AdminResult>(
    (payload as { preview?: boolean }).preview ? { ok: true, preview } : { ok: true, item: { ...item, type: "dividend" } },
  );

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const held = (control: HTMLElement) => control.getAttribute("aria-disabled") === "true";
const answer = () => screen.getByRole("status");

describe("toPerShare", () => {
  it("takes an amount above ₹0 in whole paise", () => {
    expect(toPerShare("2")).toBe(2);
    expect(toPerShare("0.05")).toBe(0.05);
    expect(toPerShare(" 1.5 ")).toBe(1.5);
  });

  it("refuses anything else", () => {
    for (const text of ["", "0", "1.234", "-1", "abc"]) expect(toPerShare(text)).toBeNaN();
  });
});

describe("postProblem", () => {
  it("needs a headline within the limit, and a body within its own", () => {
    expect(postProblem("Rates cut", "")).toBeUndefined();
    expect(postProblem("  ", "")).toBe("Write a headline.");
    expect(postProblem("x".repeat(FEED_HEADLINE_MAX + 1), "")).toBe(`Write a headline of 1 to ${FEED_HEADLINE_MAX} characters.`);
    expect(postProblem("Rates cut", "x".repeat(FEED_BODY_MAX + 1))).toBe(`Keep the details to ${FEED_BODY_MAX} characters.`);
  });
});

describe("FeedComposer", () => {
  it("says Loading once while the companies load, and offers nothing", () => {
    setup({ companies: null });

    expect(screen.getByRole("region", { name: "Feed" })).toBeInTheDocument();
    expect(screen.getAllByText("Loading", { selector: "[data-sr-only]" })).toHaveLength(1);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says why the companies did not load, and tries again", async () => {
    const { onRetry } = setup({ companies: null, error: "Cannot reach the server. Check your connection." });

    expect(screen.getByRole("alert")).toHaveTextContent("Cannot reach the server.");
    await userEvent.click(button("Try again"));
    expect(onRetry).toHaveBeenCalled();
  });

  it("posts news after the terminal's question, then clears the form", async () => {
    const { send } = setup();

    await userEvent.click(button("NEXO"));
    await userEvent.type(screen.getByLabelText("Headline"), "Nexora wins a contract");
    await userEvent.type(screen.getByLabelText("Details"), "Worth two years of sales.");
    await userEvent.click(button("Review news"));

    const step = screen.getByRole("group", { name: "Confirm news" });
    expect(step).toHaveTextContent("NEXO (Nexora)");
    expect(step).toHaveTextContent("Nexora wins a contract");
    expect(step).toHaveTextContent("Worth two years of sales.");
    await userEvent.click(button("Post news"));

    expect(send).toHaveBeenCalledWith("admin:news", {
      stockId: "s1",
      headline: "Nexora wins a contract",
      body: "Worth two years of sales.",
    });
    expect(answer()).toHaveTextContent("Posted news: “Nexora wins a contract”");
    expect(screen.getByLabelText("Headline")).toHaveValue("");
  });

  it("posts a rumour about no company, with no details", async () => {
    const { send } = setup();

    await userEvent.click(button("Rumour"));
    await userEvent.type(screen.getByLabelText("Headline"), "A merger is coming");
    await userEvent.click(button("Review rumour"));
    expect(screen.getByRole("group", { name: "Confirm rumour" })).toHaveTextContent("None");
    await userEvent.click(button("Post rumour"));

    expect(send).toHaveBeenCalledWith("admin:rumour", { headline: "A merger is coming" });
  });

  it("holds a post with no headline, and says why", () => {
    setup();

    expect(held(button("Review news"))).toBe(true);
    expect(button("Review news")).toHaveAccessibleDescription("Write a headline.");
  });

  it("keeps editing when the question is cancelled, and sends nothing", async () => {
    const { send } = setup();

    await userEvent.type(screen.getByLabelText("Headline"), "Rates cut");
    await userEvent.click(button("Review news"));
    await userEvent.click(button("Keep editing"));

    expect(send).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Headline")).toHaveValue("Rates cut");
  });

  it("shows the server's refusal, and keeps what was typed", async () => {
    setup({}, () => Promise.resolve({ ok: false, error: "Write a headline of 1 to 140 characters." }));

    await userEvent.type(screen.getByLabelText("Headline"), "Rates cut");
    await userEvent.click(button("Review news"));
    await userEvent.click(button("Post news"));

    expect(answer()).toHaveTextContent("Refused. Write a headline of 1 to 140 characters.");
    expect(screen.getByLabelText("Headline")).toHaveValue("Rates cut");
  });

  it("previews a dividend, and pays it only once the symbol is typed", async () => {
    const { send } = setup({}, dividendServer);

    await userEvent.click(button("Dividend"));
    await userEvent.click(button("NEXO"));
    await userEvent.type(screen.getByLabelText("Amount per share (₹)"), "2");
    await userEvent.click(button("Preview dividend"));

    expect(send).toHaveBeenCalledWith("admin:dividend", { stockId: "s1", perShare: 2, preview: true });
    const figures = screen.getByRole("group", { name: "Dividend preview" });
    expect(within(figures).getByText("12")).toBeInTheDocument();
    expect(within(figures).getByText("₹480.00")).toBeInTheDocument();
    expect(figures).toHaveTextContent("cannot be undone");

    await userEvent.click(button("Pay dividend"));
    expect(send).toHaveBeenCalledTimes(1);

    await userEvent.type(screen.getByLabelText("Type NEXO to confirm"), "NEXO");
    await userEvent.click(button("Pay dividend"));

    expect(send).toHaveBeenLastCalledWith("admin:dividend", { stockId: "s1", perShare: 2 });
    expect(answer()).toHaveTextContent("Paid ₹2.00 per share to 12 holders (₹480.00).");
    expect(screen.queryByRole("group", { name: "Dividend preview" })).not.toBeInTheDocument();
  });

  it("shows what shorts are charged, and drops the preview when the amount changes", async () => {
    setup({}, () => Promise.resolve({ ok: true, preview: { ...preview, shorts: 2, charged: 40 } }));

    await userEvent.click(button("Dividend"));
    await userEvent.click(button("APEX"));
    await userEvent.type(screen.getByLabelText("Amount per share (₹)"), "2");
    await userEvent.click(button("Preview dividend"));
    expect(screen.getByRole("group", { name: "Dividend preview" })).toHaveTextContent("2, charged ₹40.00");

    await userEvent.type(screen.getByLabelText("Amount per share (₹)"), "5");
    expect(screen.queryByRole("group", { name: "Dividend preview" })).not.toBeInTheDocument();
  });

  it("holds a dividend preview until a company and an amount are given", async () => {
    setup();

    await userEvent.click(button("Dividend"));
    expect(held(button("Preview dividend"))).toBe(true);
    expect(button("Preview dividend")).toHaveAccessibleDescription("Choose a company.");

    await userEvent.click(button("NEXO"));
    await userEvent.type(screen.getByLabelText("Amount per share (₹)"), "1.234");
    expect(held(button("Preview dividend"))).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent("Enter an amount above ₹0, with at most two decimals.");
  });

  it("shows a refused preview as the server wrote it", async () => {
    setup({}, () => Promise.resolve({ ok: false, error: "Dividends are paid once trading has opened." }));

    await userEvent.click(button("Dividend"));
    await userEvent.click(button("NEXO"));
    await userEvent.type(screen.getByLabelText("Amount per share (₹)"), "2");
    await userEvent.click(button("Preview dividend"));

    expect(answer()).toHaveTextContent("Refused. Dividends are paid once trading has opened.");
    expect(screen.queryByRole("group", { name: "Dividend preview" })).not.toBeInTheDocument();
  });

  it("never pays again by itself when the answer is lost, and asks for a fresh preview", async () => {
    const { send } = setup({}, (event, payload) =>
      (payload as { preview?: boolean }).preview
        ? Promise.resolve({ ok: true, preview })
        : Promise.resolve({ ok: false, error: ADMIN_LOST }),
    );

    await userEvent.click(button("Dividend"));
    await userEvent.click(button("NEXO"));
    await userEvent.type(screen.getByLabelText("Amount per share (₹)"), "2");
    await userEvent.click(button("Preview dividend"));
    await userEvent.type(screen.getByLabelText("Type NEXO to confirm"), "NEXO");
    await userEvent.click(button("Pay dividend"));

    expect(answer()).toHaveTextContent("Not confirmed. This could not be confirmed, check the state");
    expect(send).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("group", { name: "Dividend preview" })).not.toBeInTheDocument();
  });

  it("holds every send while offline and says why, keeping the draft", async () => {
    setup({ connected: false });

    await userEvent.type(screen.getByLabelText("Headline"), "Rates cut");

    expect(held(button("Review news"))).toBe(true);
    expect(button("Review news")).toHaveAccessibleDescription(
      "You are offline. Nothing can be sent until the console reconnects.",
    );
  });

  it("shows a post as busy while its answer is awaited", async () => {
    setup({}, never);

    await userEvent.type(screen.getByLabelText("Headline"), "Rates cut");
    await userEvent.click(button("Review news"));
    await userEvent.click(button("Post news"));

    expect(button("Post news")).toHaveAttribute("aria-busy", "true");
  });
});

describe("FeedComposer round locks", () => {
  const locks = {
    rumour: "Rumours are not available until Session 2.",
    dividend: "Dividends are not available until Session 2.",
  };

  it("holds a rumour and a dividend until their session, and says why", () => {
    setup({ locks });
    fireEvent.click(button("Rumour"));
    expect(held(button("Review rumour"))).toBe(true);
    expect(screen.getByText(locks.rumour)).toBeTruthy();
    fireEvent.click(button("Dividend"));
    expect(held(button("Preview dividend"))).toBe(true);
    expect(screen.getByText(locks.dividend)).toBeTruthy();
  });

  it("leaves news open", () => {
    setup({ locks });
    fireEvent.change(screen.getByLabelText("Headline"), { target: { value: "TEST news" } });
    expect(held(button("Review news"))).toBe(false);
  });
});
