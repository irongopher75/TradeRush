import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminResult, RoundState, RoundStep } from "@trade-rush/shared";
import { ADMIN_LOST } from "../../lib/socketClient";
import { RoundCard, type RoundCardProps } from "./RoundCard";

const block: RoundStep = { kind: "block", session: 1, block: 1, label: "Session 1, block 1", durationMs: 1_080_000 };
const pause: RoundStep = { kind: "break", session: 1, block: 1, label: "Session 1, break 1", durationMs: 180_000 };
const running: RoundState = {
  phase: "running",
  stepIndex: 0,
  step: block,
  next: pause,
  remainingMs: 605_000,
  session: 1,
  unlocked: [],
  interestDue: false,
  overrideAllowed: false,
};
const waiting: RoundState = { ...running, phase: "waiting", step: null, next: block, remainingMs: 0, session: null };
const paused: RoundState = { ...running, phase: "paused" };
const ended: RoundState = { ...running, phase: "ended", step: null, next: null, remainingMs: 0, session: 3 };

const done = () => Promise.resolve<AdminResult>({ ok: true, done: "Done it." });
const never = () => new Promise<AdminResult>(() => {});

function setup(props: Partial<RoundCardProps> = {}, answer: () => Promise<AdminResult> = done) {
  const send = vi.fn(answer) as unknown as RoundCardProps["send"] & ReturnType<typeof vi.fn>;
  const onInterest = vi.fn();
  const all: RoundCardProps = { round: running, tradingOpen: true, connected: true, onInterest, ...props, send };
  const view = render(<RoundCard {...all} />);
  return {
    send,
    onInterest,
    rerender: (next: Partial<RoundCardProps>) => view.rerender(<RoundCard {...all} {...next} />),
  };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const absent = (name: string | RegExp) => expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
const held = (control: HTMLElement) => control.getAttribute("aria-disabled") === "true";
const card = () => screen.getByRole("region", { name: "Round" });

afterEach(() => vi.useRealTimers());

describe("RoundCard", () => {
  it("says Loading once and offers nothing until the round comes", () => {
    setup({ round: null });

    expect(screen.getAllByText("Loading", { selector: "[data-sr-only]" })).toHaveLength(1);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers only the start while waiting, with the first step next", async () => {
    const { send } = setup({ round: waiting });

    expect(card()).toHaveTextContent("Not started");
    expect(card()).toHaveTextContent("Next: Session 1, block 1");
    for (const name of ["Pause round", "Resume round", "Extend step", "Skip step", "Close market"]) absent(name);
    await userEvent.click(button("Start round"));
    expect(send).not.toHaveBeenCalled();
    await userEvent.click(button("Start round"));

    expect(send).toHaveBeenCalledWith("round:start", {});
    expect(screen.getByRole("status")).toHaveTextContent("Done it.");
  });

  it("holds the start until the market is open, and says why", () => {
    setup({ round: waiting, tradingOpen: false });

    expect(held(button("Start round"))).toBe(true);
    expect(button("Start round")).toHaveAccessibleDescription("Open the market before starting the round.");
  });

  it("shows the session, step, time left as m:ss and the next step", () => {
    setup();

    expect(screen.getByRole("heading", { level: 3, name: "Session 1" })).toBeInTheDocument();
    expect(card()).toHaveTextContent("Running");
    expect(card()).toHaveTextContent("Session 1, block 1");
    expect(screen.getByText("10:05")).toHaveAttribute("data-figure");
    expect(card()).toHaveTextContent("Next: Session 1, break 1");
    absent("Start round");
    absent("Resume round");
  });

  it("counts down between snapshots while running, and takes the next snapshot's time", () => {
    vi.useFakeTimers();
    const { rerender } = setup();

    act(() => void vi.advanceTimersByTime(6_000));
    expect(screen.getByText("9:59")).toBeInTheDocument();

    rerender({ round: { ...running, remainingMs: 900_000 } });
    expect(screen.getByText("15:00")).toBeInTheDocument();
  });

  it("stands still while paused, and offers to resume", async () => {
    vi.useFakeTimers();
    const { send } = setup({ round: paused });

    act(() => void vi.advanceTimersByTime(30_000));
    expect(screen.getByText("10:05")).toBeInTheDocument();
    expect(card()).toHaveTextContent("Paused");
    absent("Pause round");

    fireEvent.click(button("Resume round"));
    await act(async () => fireEvent.click(button("Resume round")));
    expect(send).toHaveBeenCalledWith("round:resume", {});
  });

  it("pauses after the question is answered, and Cancel sends nothing", async () => {
    const { send } = setup();

    await userEvent.click(button("Pause round"));
    await userEvent.click(button("Cancel"));
    expect(send).not.toHaveBeenCalled();
    await userEvent.click(button("Pause round"));
    await userEvent.click(button("Pause round"));

    expect(send).toHaveBeenCalledWith("round:pause", {});
  });

  it("extends by whole minutes from 1 to 15", async () => {
    const { send } = setup();
    const field = screen.getByLabelText("Extra minutes");

    expect(held(button("Extend step"))).toBe(true);
    await userEvent.type(field, "16");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter whole minutes from 1 to 15.");
    await userEvent.clear(field);
    await userEvent.type(field, "5");
    await userEvent.click(button("Extend step"));
    expect(screen.getByRole("group", { name: "Confirm extend" })).toHaveTextContent(
      "Add 5 minutes to Session 1, block 1.",
    );
    await userEvent.click(button("Extend step"));

    expect(send).toHaveBeenCalledWith("round:extend", { minutes: 5 });
    expect(screen.getByLabelText("Extra minutes")).toHaveValue("");
  });

  it.each([
    ["Skip step", "SKIP", "round:skip"],
    ["Close market", "CLOSE", "round:close"],
  ])("%s needs %s typed", async (name, word, event) => {
    const { send } = setup();

    await userEvent.click(button(name));
    await userEvent.click(button(name));
    expect(send).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText(`Type ${word} to confirm`), word);
    await userEvent.click(button(name));

    expect(send).toHaveBeenCalledWith(event, { word });
    expect(screen.queryByLabelText(`Type ${word} to confirm`)).not.toBeInTheDocument();
  });

  it("drops an open question once the step it was asked about has passed", async () => {
    const { rerender } = setup();

    await userEvent.click(button("Skip step"));
    rerender({ round: { ...running, stepIndex: 1, step: pause } });

    expect(screen.queryByLabelText("Type SKIP to confirm")).not.toBeInTheDocument();
  });

  it("hides the override unless the server allows it", () => {
    setup();

    absent("Open loans");
    expect(card()).not.toHaveTextContent("Override");
  });

  it("opens a locked feature only once OVERRIDE is typed", async () => {
    const { send } = setup({ round: { ...running, overrideAllowed: true, unlocked: ["rumours"] } });

    expect(button("Reset rumours")).toBeInTheDocument();
    await userEvent.click(button("Open short selling"));
    await userEvent.type(screen.getByLabelText("Type OVERRIDE to confirm"), "OVERRIDE");
    await userEvent.click(button("Open short selling"));

    expect(send).toHaveBeenCalledWith("round:override", { feature: "shorting", on: true, word: "OVERRIDE" });
  });

  it("returns an open feature to the schedule", async () => {
    const { send } = setup({ round: { ...running, overrideAllowed: true, unlocked: ["rumours"] } });

    await userEvent.click(button("Reset rumours"));
    await userEvent.type(screen.getByLabelText("Type OVERRIDE to confirm"), "OVERRIDE");
    await userEvent.click(button("Reset rumours"));

    expect(send).toHaveBeenCalledWith("round:override", { feature: "rumours", on: false, word: "OVERRIDE" });
  });

  it("says the market has closed once ended, and offers only going back or restarting", () => {
    setup({ round: { ...ended, overrideAllowed: true } });

    expect(card()).toHaveTextContent("Ended");
    expect(card()).toHaveTextContent("The market has closed.");
    expect(screen.getAllByRole("button").map((control) => control.textContent)).toEqual([
      "Back one step",
      "Restart session 1",
      "Restart session 2",
      "Restart session 3",
      "Restart event",
    ]);
  });

  it("prompts for interest only when due, and only points at the panel", async () => {
    const { send, onInterest, rerender } = setup();
    absent("Go to Interest");

    rerender({ round: { ...running, interestDue: true } });
    expect(card()).toHaveTextContent("Interest due");
    await userEvent.click(button("Go to Interest"));

    expect(onInterest).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("holds every action while offline and marks the round not live", () => {
    setup({ connected: false, round: { ...running, overrideAllowed: true } });

    expect(screen.getByText("Not live")).toBeInTheDocument();
    for (const name of ["Pause round", "Extend step", "Skip step", "Close market", "Open loans"]) {
      expect(held(button(name))).toBe(true);
    }
    expect(button("Pause round")).toHaveAccessibleDescription(
      "You are offline. Nothing can be sent until the console reconnects.",
    );
  });

  it("shows the action as busy while the answer is awaited", async () => {
    const { send } = setup({}, never);

    await userEvent.click(button("Pause round"));
    await userEvent.click(button("Pause round"));
    await userEvent.click(button("Pause round"));

    expect(button("Pause round")).toHaveAttribute("aria-busy", "true");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("says a lost answer could not be confirmed, and a refusal in the server's words", async () => {
    const answers: AdminResult[] = [
      { ok: false, error: ADMIN_LOST },
      { ok: false, error: "The round is already paused." },
    ];
    const { send } = setup({}, () => Promise.resolve(answers.shift()!));
    const askAndConfirm = async () => {
      await userEvent.click(button("Pause round"));
      await userEvent.click(button("Pause round"));
    };

    await askAndConfirm();
    expect(screen.getByRole("status")).toHaveTextContent("Not confirmed.");
    expect(send).toHaveBeenCalledTimes(1);
    await askAndConfirm();
    expect(screen.getByRole("status")).toHaveTextContent("Refused. The round is already paused.");
  });

  it("ends the session only once END is typed, and shows the event controls block", async () => {
    const { send } = setup();

    expect(screen.getByRole("group", { name: "Event controls" })).toBeInTheDocument();
    await userEvent.click(button("End session"));
    expect(screen.getByText(/the blocks and breaks left in it will not run/)).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("Type END to confirm"), "END");
    await userEvent.click(button("End session"));

    expect(send).toHaveBeenCalledWith("round:endSession", { word: "END" });
  });

  it("offers the hard stop apart from the clock controls, and sends it only once STOP is typed", async () => {
    const { send } = setup();

    const stop = button("Hard stop");
    expect(screen.getByText("Halts every company and pauses the clock at once.")).toBeInTheDocument();
    await userEvent.click(stop);
    expect(screen.getByText(/Halt every company until resumed, and pause the round clock/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Type STOP to confirm"), "STO");
    await userEvent.click(button("Hard stop"));
    expect(send).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("Type STOP to confirm"), "P");
    await userEvent.click(button("Hard stop"));

    expect(send).toHaveBeenCalledWith("admin:hardStop", { word: "STOP" });
  });

  it("offers the hard stop before the round starts and while paused, but not End session before the start, and neither once ended", () => {
    const view = setup({ round: waiting });
    expect(button("Hard stop")).toBeInTheDocument();
    absent("End session");
    view.rerender({ round: paused });
    expect(button("Hard stop")).toBeInTheDocument();
    expect(button("End session")).toBeInTheDocument();
    view.rerender({ round: ended });
    absent("Hard stop");
    absent("End session");
  });

  it("leaves out End session during an intermission, whose session is already over", () => {
    setup({ round: { ...paused, step: { ...paused.step!, kind: "intermission" } } });
    expect(button("Hard stop")).toBeInTheDocument();
    absent("End session");
  });

  it("holds the new controls while offline", () => {
    setup({ connected: false });
    expect(held(button("Hard stop"))).toBe(true);
    expect(held(button("End session"))).toBe(true);
  });

  it("keeps the focus on the card when the control holding it leaves", async () => {
    setup();

    await userEvent.click(button("Pause round"));
    await userEvent.click(button("Cancel"));

    expect(screen.getByRole("heading", { name: "Round" })).toHaveFocus();
  });
});

describe("RoundCard going back and restarting", () => {
  const second: RoundState = { ...running, stepIndex: 6, session: 2 };
  const typeAndConfirm = async (label: string, word: string) => {
    await userEvent.click(button(label));
    await userEvent.type(screen.getByRole("textbox"), word);
    await userEvent.click(button(label));
  };

  it("offers neither before the start, and no step back from the first step", () => {
    const { rerender } = setup({ round: waiting });
    for (const name of [/Restart/, "Back one step"]) absent(name);

    rerender({ round: running });
    absent("Back one step");
    expect(button("Restart event")).toBeInTheDocument();
  });

  it("goes back only after BACK is typed", async () => {
    const { send } = setup({ round: second });

    await typeAndConfirm("Back one step", "BACK");

    expect(send).toHaveBeenCalledWith("round:back", { word: "BACK" });
  });

  it("offers a restart of each session reached and of the event, saying what it undoes", async () => {
    const { send } = setup({ round: second });
    absent("Restart session 3");

    await userEvent.click(button("Restart session 1"));
    expect(screen.getByRole("group", { name: "Confirm restart session 1" })).toHaveTextContent("money, shares and prices back");
    await userEvent.click(button("Cancel"));
    await typeAndConfirm("Restart session 2", "RESTART");

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("round:restart", { word: "RESTART", session: 2 });
  });

  it("still offers both after the bell, and holds them while offline", () => {
    const { rerender } = setup({ round: ended });
    expect(held(button("Back one step"))).toBe(false);
    expect(held(button("Restart event"))).toBe(false);

    rerender({ round: ended, connected: false });
    expect(held(button("Back one step"))).toBe(true);
    expect(button("Restart event")).toHaveAccessibleDescription(/.+/);
  });
});
