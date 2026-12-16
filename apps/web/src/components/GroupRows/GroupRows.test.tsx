import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AdminResult, OrganizerState } from "@trade-rush/shared";
import { ADMIN_LOST } from "../../lib/socketClient";
import { GroupRows, type GroupRowsProps } from "./GroupRows";

const groups: OrganizerState["groups"] = [
  { captain: "Bulls", members: ["Bulls", "Lions", "Hawks"] },
  { captain: "Otters", members: ["Otters", "Bears"] },
];
const never = () => new Promise<AdminResult>(() => {});

function setup(props: Partial<GroupRowsProps> = {}, answer?: AdminResult) {
  const send = vi.fn<GroupRowsProps["send"]>(answer ? () => Promise.resolve(answer) : never);
  const all: GroupRowsProps = { groups, onBreak: true, connected: true, send, ...props };
  const view = render(<GroupRows {...all} />);
  return { send, rerender: (next: Partial<GroupRowsProps>) => view.rerender(<GroupRows {...all} {...next} />) };
}

const group = (captain: string) => screen.getByRole("listitem", { name: new RegExp(`led by ${captain}`) });
const held = (control: HTMLElement) => control.getAttribute("aria-disabled") === "true";

describe("GroupRows", () => {
  it("lists each group with its captain marked and every member", () => {
    setup();

    const bulls = group("Bulls");
    expect(within(bulls).getByText("Captain")).toBeInTheDocument();
    expect(within(bulls).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "BullsCaptain",
      "Lions",
      "Hawks",
    ]);
    expect(within(group("Otters")).getAllByRole("listitem")).toHaveLength(2);
  });

  it("asks before splitting, and splits by the captain's name once confirmed", async () => {
    const { send } = setup({}, { ok: true, done: "Bulls, Lions and Hawks are back on their own." });

    await userEvent.click(within(group("Bulls")).getByRole("button", { name: "Split" }));
    expect(send).not.toHaveBeenCalled();
    const question = screen.getByRole("group", { name: "Confirm split" });
    expect(question).toHaveTextContent(/Bulls, Lions and Hawks/);

    await userEvent.click(within(question).getByRole("button", { name: "Split group" }));

    expect(send).toHaveBeenCalledWith("admin:split", { teamName: "Bulls" });
    expect(await screen.findByRole("status")).toHaveTextContent("Bulls, Lions and Hawks are back on their own.");
    expect(screen.queryByRole("group", { name: "Confirm split" })).not.toBeInTheDocument();
  });

  it("keeps the group when the question is answered no", async () => {
    const { send } = setup();

    await userEvent.click(within(group("Otters")).getByRole("button", { name: "Split" }));
    await userEvent.click(screen.getByRole("button", { name: "Keep group" }));

    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Confirm split" })).not.toBeInTheDocument();
  });

  it("shows the split as busy and holds the other groups while it is awaited", async () => {
    setup();

    await userEvent.click(within(group("Bulls")).getByRole("button", { name: "Split" }));
    await userEvent.click(screen.getByRole("button", { name: "Split group" }));

    expect(screen.getByRole("button", { name: "Split group" })).toHaveAttribute("aria-busy", "true");
    expect(held(within(group("Otters")).getByRole("button", { name: "Split" }))).toBe(true);
  });

  it("holds Split off a break and says why", async () => {
    const { send } = setup({ onBreak: false });

    const split = within(group("Bulls")).getByRole("button", { name: "Split" });
    expect(held(split)).toBe(true);
    expect(split).toHaveAccessibleDescription(/only during a break/);
    await userEvent.click(split);
    expect(screen.queryByRole("group", { name: "Confirm split" })).not.toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("closes an open question when the break ends", async () => {
    const { rerender } = setup();

    await userEvent.click(within(group("Bulls")).getByRole("button", { name: "Split" }));
    rerender({ onBreak: false });

    expect(screen.queryByRole("group", { name: "Confirm split" })).not.toBeInTheDocument();
  });

  it("holds Split while offline and says so", () => {
    setup({ connected: false });

    const split = within(group("Bulls")).getByRole("button", { name: "Split" });
    expect(held(split)).toBe(true);
    expect(split).toHaveAccessibleDescription(/You are offline/);
  });

  it("shows a refused or lost split as an alert", async () => {
    setup({}, { ok: false, error: ADMIN_LOST });

    await userEvent.click(within(group("Bulls")).getByRole("button", { name: "Split" }));
    await userEvent.click(screen.getByRole("button", { name: "Split group" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be confirmed, check the state/);
  });

  it("says there are no groups yet", () => {
    setup({ groups: [] });

    expect(screen.getByText(/No groups yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says Loading once and offers nothing before the first snapshot", () => {
    setup({ groups: null });

    expect(screen.getAllByText("Loading")).toHaveLength(1);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
