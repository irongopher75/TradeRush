import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { TypedConfirm, matchesWord, type TypedConfirmProps } from "./TypedConfirm";

function setup(props: Partial<TypedConfirmProps> = {}) {
  const onConfirm = vi.fn(props.onConfirm ?? (() => Promise.resolve()));
  const all: TypedConfirmProps = { word: "OPEN", label: "Open market", ...props, onConfirm };
  const view = render(<TypedConfirm {...all} />);
  return {
    onConfirm,
    rerender: (next: Partial<TypedConfirmProps>) => view.rerender(<TypedConfirm {...all} {...next} />),
  };
}

const field = () => screen.getByLabelText("Type OPEN to confirm");
const button = () => screen.getByRole("button", { name: "Open market" });
const held = (control: HTMLElement) => control.getAttribute("aria-disabled") === "true";

describe("matchesWord", () => {
  it("takes the word exactly, as the terminal does, spaces around it aside", () => {
    expect(matchesWord("OPEN", "OPEN")).toBe(true);
    expect(matchesWord("  OPEN ", "OPEN")).toBe(true);
    expect(matchesWord("open", "OPEN")).toBe(false);
    expect(matchesWord("OPE", "OPEN")).toBe(false);
    expect(matchesWord("OPENED", "OPEN")).toBe(false);
  });
});

describe("TypedConfirm", () => {
  it("holds the action until the word is typed exactly", async () => {
    const { onConfirm } = setup();

    expect(held(button())).toBe(true);
    await userEvent.type(field(), "open");
    await userEvent.click(button());
    expect(onConfirm).not.toHaveBeenCalled();

    await userEvent.clear(field());
    await userEvent.type(field(), "OPEN");
    expect(held(button())).toBe(false);
    await userEvent.click(button());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("confirms with Enter once the word is typed", async () => {
    const { onConfirm } = setup();

    await userEvent.type(field(), "OPEN{Enter}");

    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("empties the field after confirming, so a second send needs the word again", async () => {
    setup();

    await userEvent.type(field(), "OPEN");
    await userEvent.click(button());

    expect(field()).toHaveValue("");
    expect(held(button())).toBe(true);
  });

  it("shows the action as busy while pending, and takes no second click", async () => {
    const { onConfirm, rerender } = setup();
    await userEvent.type(field(), "OPEN");

    rerender({ pending: true });
    await userEvent.click(button());

    expect(button()).toHaveAttribute("aria-busy", "true");
    expect(field()).toHaveAttribute("readonly");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("is held with its reason shown when it cannot be used", async () => {
    const { onConfirm } = setup({ disabledReason: "You are offline." });

    await userEvent.type(field(), "OPEN");
    await userEvent.click(button());

    expect(screen.getByText("You are offline.")).toBeInTheDocument();
    expect(button()).toHaveAccessibleDescription("You are offline.");
    expect(held(button())).toBe(true);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
