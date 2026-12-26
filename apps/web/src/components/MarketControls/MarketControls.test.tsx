import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AdminResult, Company, OrganizerState } from "@trade-rush/shared";
import { ADMIN_LOST } from "../../lib/socketClient";
import { MarketControls, haltText, toMinutes, type MarketControlsProps } from "./MarketControls";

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
const closed: OrganizerState = {
  tradingOpen: false,
  onBreak: false,
  marginOn: false,
  botsOn: true,
  bots: [],
  registrationOpen: true,
  unsaved: 0,
  round: { phase: "waiting", stepIndex: 0, step: null, next: null, remainingMs: 0, session: null, unlocked: [], interestDue: false, overrideAllowed: false },
  halts: { halts: [], serverNow: 0 },
  teams: [],
  groups: [],
  result: null,
};
const open: OrganizerState = { ...closed, tradingOpen: true };
const done = (text: string) => () => Promise.resolve<AdminResult>({ ok: true, done: text });
const never = () => new Promise<AdminResult>(() => {});

function setup(props: Partial<MarketControlsProps> = {}, answer: () => Promise<AdminResult> = done("Done.")) {
  const send = vi.fn(answer) as unknown as MarketControlsProps["send"] & ReturnType<typeof vi.fn>;
  const all: MarketControlsProps = { state: open, companies, connected: true, ...props, send };
  const view = render(<MarketControls {...all} />);
  return { send, rerender: (next: Partial<MarketControlsProps>) => view.rerender(<MarketControls {...all} {...next} />) };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const row = (name: string) => screen.getByRole("region", { name });
const held = (control: HTMLElement) => control.getAttribute("aria-disabled") === "true";

describe("toMinutes", () => {
  it("reads empty as until resumed, and whole minutes from 1 to 180", () => {
    expect(toMinutes("")).toBeNull();
    expect(toMinutes("  ")).toBeNull();
    expect(toMinutes("5")).toBe(5);
    expect(toMinutes("180")).toBe(180);
  });

  it("refuses anything else", () => {
    for (const text of ["0", "181", "2.5", "-1", "five"]) expect(toMinutes(text)).toBeNaN();
  });
});

describe("haltText", () => {
  it("says what the terminal says before it asks", () => {
    expect(haltText("NEXO (Nexora)", 1)).toBe("Halt NEXO (Nexora) for 1 minute.");
    expect(haltText("all companies", 5)).toBe("Halt all companies for 5 minutes.");
    expect(haltText("all companies", null)).toBe("Halt all companies until resumed.");
  });
});

describe("MarketControls", () => {
  it("says Loading once and offers nothing until the first state comes", () => {
    setup({ state: null });

    expect(screen.getByRole("region", { name: "Market" })).toBeInTheDocument();
    expect(screen.getAllByText("Loading", { selector: "[data-sr-only]" })).toHaveLength(1);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("opens the market only once OPEN is typed, and shows the answer", async () => {
    const { send } = setup({ state: closed }, done("The market is open."));

    expect(within(row("Trading")).getByText("Not open")).toBeInTheDocument();
    await userEvent.click(button("Open market"));
    expect(send).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText("Type OPEN to confirm"), "OPEN");
    await userEvent.click(button("Open market"));

    expect(send).toHaveBeenCalledWith("admin:open", {});
    expect(within(row("Trading")).getByRole("status")).toHaveTextContent("The market is open.");
  });

  it("offers no opening once the market is open", () => {
    setup({ state: open });

    expect(within(row("Trading")).getByText("Open")).toBeInTheDocument();
    expect(screen.queryByLabelText("Type OPEN to confirm")).not.toBeInTheDocument();
  });

  it("holds a break until the market is open, and says why", () => {
    setup({ state: closed });

    expect(held(button("Start break"))).toBe(true);
    expect(button("Start break")).toHaveAccessibleDescription("A break needs an open market.");
  });

  it("starts a break after the terminal's question is answered", async () => {
    const { send } = setup({}, done("The market is on a break."));

    await userEvent.click(button("Start break"));
    expect(screen.getByRole("group", { name: "Confirm break" })).toHaveTextContent(
      "Start a market break: every new order is refused",
    );
    await userEvent.click(button("Start break"));

    expect(send).toHaveBeenCalledWith("admin:break", { on: true });
    expect(within(row("Break")).getByRole("status")).toHaveTextContent("The market is on a break.");
    expect(screen.queryByRole("group", { name: "Confirm break" })).not.toBeInTheDocument();
  });

  it("ends a break, and cancelling the question sends nothing", async () => {
    const { send } = setup({ state: { ...open, onBreak: true } });

    expect(within(row("Break")).getByText("On a break")).toBeInTheDocument();
    await userEvent.click(button("End break"));
    await userEvent.click(button("Cancel"));
    expect(send).not.toHaveBeenCalled();

    await userEvent.click(button("End break"));
    await userEvent.click(button("End break"));
    expect(send).toHaveBeenCalledWith("admin:break", { on: false });
  });

  it("pauses registration after a question, and says so in the row", async () => {
    const { send } = setup({ state: closed }, done("Registration is paused."));

    expect(within(row("Registration")).getByText("Open")).toBeInTheDocument();
    await userEvent.click(button("Pause registration"));
    expect(screen.getByRole("group", { name: "Confirm pause registration" })).toHaveTextContent("no new team can register");
    await userEvent.click(button("Pause registration"));

    expect(send).toHaveBeenCalledWith("admin:registration", { open: false });
    expect(within(row("Registration")).getByRole("status")).toHaveTextContent("Registration is paused.");
  });

  it("resumes a paused registration, and cancelling sends nothing", async () => {
    const { send } = setup({ state: { ...closed, registrationOpen: false } });

    expect(within(row("Registration")).getByText("Paused")).toBeInTheDocument();
    await userEvent.click(button("Resume registration"));
    await userEvent.click(button("Cancel"));
    expect(send).not.toHaveBeenCalled();

    await userEvent.click(button("Resume registration"));
    await userEvent.click(button("Resume registration"));
    expect(send).toHaveBeenCalledWith("admin:registration", { open: true });
  });

  it("offers no pause once the market is open: registration is closed for good", () => {
    setup({ state: { ...open, registrationOpen: false } });

    expect(within(row("Registration")).getByText("Closed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /registration/i })).not.toBeInTheDocument();
    expect(within(row("Registration")).getByText(/cannot be reopened/)).toBeInTheDocument();
  });

  it("holds the registration switch while offline", () => {
    setup({ state: closed, connected: false });
    expect(held(button("Pause registration"))).toBe(true);
  });

  it("shows the server's refusal as a refusal", async () => {
    setup({}, () => Promise.resolve({ ok: false, error: "The market is already on a break." }));

    await userEvent.click(button("Start break"));
    await userEvent.click(button("Start break"));

    expect(within(row("Break")).getByRole("status")).toHaveTextContent(
      "Refused. The market is already on a break.",
    );
  });

  it("switches margin and bots to the opposite of their current state", async () => {
    const { send } = setup();

    expect(within(row("Margin trading")).getByText("Off")).toBeInTheDocument();
    await userEvent.click(button("Turn margin trading on"));
    expect(screen.getByRole("group", { name: "Confirm margin trading" })).toHaveTextContent(
      "teams may borrow up to ₹1,00,000.00 and short up to ₹50,000.00",
    );
    await userEvent.click(button("Turn margin trading on"));
    expect(send).toHaveBeenCalledWith("admin:margin", { on: true });

    expect(within(row("Market bots")).getByText("On")).toBeInTheDocument();
    await userEvent.click(button("Turn market bots off"));
    await userEvent.click(button("Turn market bots off"));
    expect(send).toHaveBeenCalledWith("admin:bots", { on: false });
  });

  it("halts one company for some minutes", async () => {
    const { send } = setup({}, done("Halted NEXO (Nexora) for 5 minutes."));

    await userEvent.click(button("NEXO"));
    await userEvent.type(screen.getByLabelText("Minutes"), "5");
    await userEvent.click(button("Review halt"));
    expect(screen.getByRole("group", { name: "Confirm halt" })).toHaveTextContent(
      "Halt NEXO (Nexora) for 5 minutes.",
    );
    await userEvent.click(button("Halt"));

    expect(send).toHaveBeenCalledWith("admin:halt", { action: "halt", stockId: "s1", minutes: 5 });
    expect(within(row("Halts")).getAllByRole("status")[0]).toHaveTextContent("Halted NEXO (Nexora) for 5 minutes.");
  });

  it("halts every company until resumed when no minutes are given", async () => {
    const { send } = setup();

    await userEvent.click(button("All companies"));
    await userEvent.click(button("Review halt"));
    expect(screen.getByRole("group", { name: "Confirm halt" })).toHaveTextContent(
      "Halt all companies until resumed.",
    );
    await userEvent.click(button("Halt"));

    expect(send).toHaveBeenCalledWith("admin:halt", { action: "halt" });
  });

  it("holds a halt with no company chosen, or minutes out of range", async () => {
    setup();

    expect(held(button("Review halt"))).toBe(true);
    expect(button("Review halt")).toHaveAccessibleDescription("Choose a company, or all companies.");

    await userEvent.click(button("APEX"));
    await userEvent.type(screen.getByLabelText("Minutes"), "500");
    expect(held(button("Review halt"))).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent("Enter whole minutes from 1 to 180");
  });

  it("lists every halt with its end, and resumes one or all", async () => {
    const halts = {
      halts: [
        { stockId: "s1", until: null, reason: "manual" as const },
        { stockId: "s2", until: Date.UTC(2026, 0, 1, 9, 5), reason: "breaker" as const },
      ],
      serverNow: 0,
    };
    const { send } = setup({ state: { ...open, halts } });

    const list = screen.getByRole("list", { name: "Halted companies" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).getByText(/until resumed/)).toBeInTheDocument();
    expect(within(list).getByText(/Circuit breaker/)).toBeInTheDocument();
    expect(within(row("Halts")).getByText("2 halted")).toBeInTheDocument();

    await userEvent.click(button("Resume NEXO"));
    expect(screen.getByRole("group", { name: "Confirm resume" })).toHaveTextContent("Resume NEXO (Nexora).");
    await userEvent.click(button("Resume"));
    expect(send).toHaveBeenCalledWith("admin:halt", { action: "resume", stockId: "s1" });

    await userEvent.click(button("Resume all"));
    expect(screen.getByRole("group", { name: "Confirm resume" })).toHaveTextContent("Resume all companies.");
    await userEvent.click(button("Resume"));
    expect(send).toHaveBeenCalledWith("admin:halt", { action: "resume" });
  });

  it("says so when no company is halted", () => {
    setup();

    expect(within(row("Halts")).getByText("No company is halted.")).toBeInTheDocument();
    expect(within(row("Halts")).getByText("None")).toBeInTheDocument();
  });

  it("holds every action while offline, keeps the last state, and marks it not live", () => {
    setup({ connected: false, state: closed });

    expect(screen.getByText("Not live")).toBeInTheDocument();
    expect(within(row("Margin trading")).getByText("Off")).toBeInTheDocument();
    for (const name of ["Start break", "Turn margin trading on", "Turn market bots off", "Review halt"]) {
      expect(held(button(name))).toBe(true);
    }
    expect(button("Turn margin trading on")).toHaveAccessibleDescription(
      "You are offline. Nothing can be sent until the console reconnects.",
    );
    expect(held(button("Open market"))).toBe(true);
  });

  it("shows the action as busy while the answer is awaited", async () => {
    setup({}, never);

    await userEvent.click(button("Turn margin trading on"));
    await userEvent.click(button("Turn margin trading on"));

    expect(button("Turn margin trading on")).toHaveAttribute("aria-busy", "true");
  });

  it("says a lost answer could not be confirmed, and sends it only once", async () => {
    const { send } = setup({}, () => Promise.resolve({ ok: false, error: ADMIN_LOST }));

    await userEvent.click(button("Turn market bots off"));
    await userEvent.click(button("Turn market bots off"));

    expect(within(row("Market bots")).getByRole("status")).toHaveTextContent(
      "Not confirmed. This could not be confirmed, check the state",
    );
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("MarketControls after the closing bell", () => {
  const ended: OrganizerState = {
    ...open,
    onBreak: true,
    round: {
      phase: "ended",
      stepIndex: 0,
      step: null,
      next: null,
      remainingMs: 0,
      session: 3,
      unlocked: [],
      interestDue: false,
      overrideAllowed: false,
    },
  };

  it("holds the break control and says the market has closed", async () => {
    const { send } = setup({ state: ended });

    expect(held(button("End break"))).toBe(true);
    expect(button("End break")).toHaveAccessibleDescription("The market has closed.");
    await userEvent.click(button("End break"));
    expect(screen.queryByRole("group", { name: "Confirm break" })).not.toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("holds a question already open when the bell rings", async () => {
    const { send, rerender } = setup({ state: { ...open, onBreak: true } });

    await userEvent.click(button("End break"));
    rerender({ state: ended });
    await userEvent.click(button("End break"));

    expect(held(button("End break"))).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});
