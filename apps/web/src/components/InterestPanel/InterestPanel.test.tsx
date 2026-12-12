import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { INTEREST_WORD, type AdminResult } from "@trade-rush/shared";
import { ADMIN_LOST } from "../../lib/socketClient";
import { InterestPanel, type InterestPanelProps } from "./InterestPanel";

// The typed-word gate is its own component, tested there; here it only has to pass its props on.
vi.mock("../TypedConfirm/TypedConfirm", () => ({
  TypedConfirm: (props: { word: string; label: string; onConfirm: () => unknown; pending?: boolean; disabledReason?: string }) => (
    <div data-testid="gate" data-word={props.word} data-pending={String(Boolean(props.pending))}>
      <p>{props.label}</p>
      <button type="button" disabled={Boolean(props.disabledReason)} onClick={() => void props.onConfirm()}>
        Typed {props.word}
      </button>
      {props.disabledReason && <p>{props.disabledReason}</p>}
    </div>
  ),
}));

const preview = (debtors: number, total: number): AdminResult => ({ ok: true, interest: { debtors, total } });
const never = () => new Promise<AdminResult>(() => {});

function setup(answers: (AdminResult | Promise<AdminResult>)[], props: Partial<InterestPanelProps> = {}) {
  const send = vi.fn<InterestPanelProps["send"]>();
  answers.forEach((answer) => send.mockImplementationOnce(() => Promise.resolve(answer)));
  send.mockImplementation(never);
  const all = { connected: true, send, ...props };
  const view = render(<InterestPanel {...all} />);
  return { send, rerender: (next: Partial<InterestPanelProps>) => view.rerender(<InterestPanel {...all} {...next} />) };
}

const previewButton = () => screen.getByRole("button", { name: "Preview interest" });
const gate = () => screen.queryByTestId("gate");

describe("InterestPanel", () => {
  it("asks the server for a preview first, never charging from the first click", async () => {
    const { send } = setup([preview(3, 1234.5)]);

    await userEvent.click(previewButton());

    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith("admin:interest", { preview: true });
    expect(await screen.findByText(/3 teams in debt/)).toBeInTheDocument();
    expect(screen.getByText("₹1,234.50")).toBeInTheDocument();
    expect(gate()).toHaveAttribute("data-word", INTEREST_WORD);
  });

  it("shows the preview as busy while it is asked for", async () => {
    setup([]);

    await userEvent.click(previewButton());

    expect(previewButton()).toHaveAttribute("aria-busy", "true");
  });

  it("charges once the word is typed, shows the server's answer and starts over", async () => {
    const { send } = setup([preview(1, 500), { ok: true, done: "Charged ₹500.00 interest (2%) to 1 team in debt." }]);

    await userEvent.click(previewButton());
    expect(await screen.findByText(/1 team in debt/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: `Typed ${INTEREST_WORD}` }));

    expect(send).toHaveBeenLastCalledWith("admin:interest", {});
    expect(await screen.findByRole("status")).toHaveTextContent("Charged ₹500.00 interest (2%) to 1 team in debt.");
    expect(gate()).not.toBeInTheDocument();
    expect(previewButton()).toBeInTheDocument();
  });

  it("marks the gate pending while the charge is awaited", async () => {
    setup([preview(2, 80)]);

    await userEvent.click(previewButton());
    await userEvent.click(await screen.findByRole("button", { name: `Typed ${INTEREST_WORD}` }));

    expect(gate()).toHaveAttribute("data-pending", "true");
  });

  it("offers nothing to charge when no team is in debt", async () => {
    setup([preview(0, 0)]);

    await userEvent.click(previewButton());

    expect(await screen.findByText(/No team is in debt/)).toBeInTheDocument();
    expect(gate()).not.toBeInTheDocument();
  });

  it("goes back without charging when the preview is put away", async () => {
    const { send } = setup([preview(2, 80)]);

    await userEvent.click(previewButton());
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(gate()).not.toBeInTheDocument();
    expect(send).toHaveBeenCalledOnce();
  });

  it("shows a refused preview as an alert", async () => {
    setup([{ ok: false, error: "Not allowed." }]);

    await userEvent.click(previewButton());

    expect(await screen.findByRole("alert")).toHaveTextContent("Not allowed.");
    expect(gate()).not.toBeInTheDocument();
  });

  it("after a lost answer, says to check and asks for a fresh preview instead of charging again", async () => {
    const { send } = setup([preview(2, 80), { ok: false, error: ADMIN_LOST }]);

    await userEvent.click(previewButton());
    await userEvent.click(await screen.findByRole("button", { name: `Typed ${INTEREST_WORD}` }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be confirmed, check the state/);
    expect(gate()).not.toBeInTheDocument();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("holds every action while offline and says why", async () => {
    const { send, rerender } = setup([preview(2, 80)]);

    await userEvent.click(previewButton());
    await screen.findByTestId("gate");
    rerender({ connected: false });

    expect(screen.getByRole("button", { name: `Typed ${INTEREST_WORD}` })).toBeDisabled();
    expect(screen.getByText(/You are offline/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(previewButton()).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(previewButton());
    expect(send).toHaveBeenCalledOnce();
  });
});
