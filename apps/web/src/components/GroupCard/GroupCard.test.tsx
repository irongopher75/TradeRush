import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { lockedMessage, type GroupState } from "@trade-rush/shared";
import type { GroupResult } from "../../lib/socketClient";
import { GroupCard, type GroupCardProps } from "./GroupCard";

const alone: GroupState = {
  onBreak: true,
  captain: "Bulls",
  isCaptain: true,
  members: [],
  invites: [],
};
const merged: GroupState = {
  ...alone,
  members: [
    { name: "Bulls", share: 0.625 },
    { name: "Lions", share: 0.375 },
  ],
};
const never = () => new Promise<GroupResult>(() => {});

function setup(props: Partial<GroupCardProps> = {}) {
  const onInvite = vi.fn<GroupCardProps["onInvite"]>(props.onInvite ?? never);
  const onRespond = vi.fn<GroupCardProps["onRespond"]>(props.onRespond ?? never);
  const onSplit = vi.fn<GroupCardProps["onSplit"]>(props.onSplit ?? never);
  const all: GroupCardProps = {
    group: alone,
    connected: true,
    pending: false,
    error: null,
    ...props,
    onInvite,
    onRespond,
    onSplit,
  };
  const view = render(<GroupCard {...all} />);
  return {
    onInvite,
    onRespond,
    onSplit,
    rerender: (next: Partial<GroupCardProps>) => view.rerender(<GroupCard {...all} {...next} />),
  };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const send = () => button("Send invitation");
const field = () => screen.getByLabelText("Invite a team or group");
const held = (control: HTMLElement) => control.getAttribute("aria-disabled") === "true";

describe("GroupCard", () => {
  it("says Loading once and offers nothing while the group is unknown", () => {
    setup({ group: null });

    expect(screen.getByRole("region", { name: "Your group" })).toBeInTheDocument();
    expect(screen.getAllByText("Loading")).toHaveLength(1);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("invites a team by name on a break, then clears the field and says it was sent", async () => {
    const { onInvite } = setup({ onInvite: () => Promise.resolve({ ok: true, done: "Invitation sent to Lions." }) });
    expect(screen.getByText(/You are trading on your own/)).toBeInTheDocument();
    expect(held(send())).toBe(true);
    expect(screen.getByText("Enter the name of a team or group.")).toBeInTheDocument();

    await userEvent.type(field(), " Lions ");
    expect(held(send())).toBe(false);
    await userEvent.click(send());

    expect(onInvite).toHaveBeenCalledWith("Lions");
    expect(await screen.findByRole("status")).toHaveTextContent("Invitation sent to Lions.");
    expect(field()).toHaveValue("");
  });

  it("shows the invite as pending while the answer is awaited", async () => {
    setup();
    await userEvent.type(field(), "Lions");
    await userEvent.click(send());

    expect(send()).toHaveAttribute("aria-busy", "true");
  });

  it("shows the server's refusal as an alert and keeps what was typed", () => {
    setup({ error: "No team called Lions." });

    expect(screen.getByRole("alert")).toHaveTextContent("No team called Lions.");
  });

  it("holds invite off a break, saying when it opens", async () => {
    setup({ group: { ...alone, onBreak: false } });
    await userEvent.type(field(), "Lions");

    expect(held(send())).toBe(true);
    expect(send()).toHaveAccessibleDescription(/when the market is on a break/);
  });

  it("holds invite while offline", () => {
    setup({ connected: false });

    expect(screen.getByText(/You are offline/)).toBeInTheDocument();
    expect(held(send())).toBe(true);
  });

  it("lists members with their shares and marks the captain", () => {
    setup({ group: merged });

    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Bulls");
    expect(rows[0]).toHaveTextContent("Captain");
    expect(rows[0]).toHaveTextContent("62.50%");
    expect(rows[1]).toHaveTextContent("Lions");
    expect(rows[1]).toHaveTextContent("37.50%");
    expect(rows[1]).not.toHaveTextContent("Captain");
    expect(screen.queryByText(/You are trading on your own/)).not.toBeInTheDocument();
  });

  it("accepts and declines an invitation", async () => {
    const invites = [{ id: "i1", from: "Wolves", size: 2 }];
    const { onRespond } = setup({ group: { ...alone, invites } });
    expect(screen.getByText(/invites you to a group of 2/)).toHaveTextContent("Wolves");

    await userEvent.click(button("Accept"));
    expect(onRespond).toHaveBeenLastCalledWith("i1", true);
  });

  it("declines", async () => {
    const { onRespond } = setup({ group: { ...alone, invites: [{ id: "i1", from: "Wolves", size: 2 }] }, onRespond: () => Promise.resolve({ ok: true, done: "Declined." }) });
    await userEvent.click(button("Decline"));

    expect(onRespond).toHaveBeenCalledWith("i1", false);
    expect(await screen.findByRole("status")).toHaveTextContent("Declined.");
  });

  it("splits only after a second step that explains it, and can be backed out of", async () => {
    const { onSplit } = setup({ group: merged, onSplit: () => Promise.resolve({ ok: true, done: "Your group has split." }) });
    await userEvent.click(button("Split group"));

    expect(onSplit).not.toHaveBeenCalled();
    const question = screen.getByRole("group", { name: "Confirm split" });
    expect(question).toHaveTextContent("in proportion to the net value each team brought in");
    expect(question).toHaveTextContent("The whole group dissolves");

    await userEvent.click(button("Keep group"));
    expect(screen.queryByRole("group", { name: "Confirm split" })).not.toBeInTheDocument();
    expect(onSplit).not.toHaveBeenCalled();

    await userEvent.click(button("Split group"));
    await userEvent.click(within(screen.getByRole("group", { name: "Confirm split" })).getByRole("button", { name: "Split group" }));
    expect(onSplit).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("status")).toHaveTextContent("Your group has split.");
    expect(screen.queryByRole("group", { name: "Confirm split" })).not.toBeInTheDocument();
  });

  it("marks the confirming split as pending while it is sent", async () => {
    setup({ group: merged });
    await userEvent.click(button("Split group"));
    await userEvent.click(within(screen.getByRole("group", { name: "Confirm split" })).getByRole("button", { name: "Split group" }));

    expect(within(screen.getByRole("group", { name: "Confirm split" })).getByRole("button", { name: "Split group" })).toHaveAttribute("aria-busy", "true");
  });

  it("closes the question if the break ends under it", async () => {
    const { rerender } = setup({ group: merged });
    await userEvent.click(button("Split group"));
    rerender({ group: { ...merged, onBreak: false } });

    expect(screen.queryByRole("group", { name: "Confirm split" })).not.toBeInTheDocument();
    expect(held(button("Split group"))).toBe(true);
  });

  it("holds split off a break", () => {
    setup({ group: { ...merged, onBreak: false } });

    expect(held(button("Split group"))).toBe(true);
    expect(button("Split group")).toHaveAccessibleDescription(/when the market is on a break/);
  });

  it("holds merging and splitting for a member, naming the captain, but still lists the group", async () => {
    const { onSplit } = setup({
      group: { ...merged, captain: "Lions", isCaptain: false, invites: [{ id: "i1", from: "Wolves", size: 3 }] },
    });

    expect(screen.getByText("Only Lions can merge or split for this group.")).toBeInTheDocument();
    for (const name of ["Send invitation", "Split group", "Accept", "Decline"]) expect(held(button(name))).toBe(true);
    await userEvent.click(button("Split group"));
    expect(screen.queryByRole("group", { name: "Confirm split" })).not.toBeInTheDocument();
    expect(onSplit).not.toHaveBeenCalled();
  });

  it("holds the other buttons while one call is in flight", () => {
    setup({ group: merged, pending: true });

    expect(held(button("Split group"))).toBe(true);
  });


  it("shows a refused invitation's locked message exactly as sent", () => {
    const locked = lockedMessage("mergers", 3);
    setup({ error: locked });
    expect(screen.getByRole("alert").textContent).toBe(locked);
  });
});

describe("GroupCard round locks", () => {
  const locked = "Mergers are not available until Session 3.";

  it("still shows a refusal when nothing but the lock is left to show", () => {
    setup({ group: alone, closed: true, error: "That invitation is gone." });
    expect(screen.getByRole("alert")).toHaveTextContent("That invitation is gone.");
  });
  const invited = { ...alone, onBreak: true, invites: [{ id: "i1", from: "TEST-bob", size: 2 }] };

  it("holds invite and accept while mergers are locked, and says why", () => {
    setup({ group: invited, lockedReason: locked });
    fireEvent.change(field(), { target: { value: "TEST-bob" } });
    expect(held(send())).toBe(true);
    expect(held(button("Accept"))).toBe(true);
    expect(screen.getByText(locked)).toBeTruthy();
  });

  it("holds invite and accept after the closing bell, but not decline", () => {
    setup({ group: invited, closed: true });
    fireEvent.change(field(), { target: { value: "TEST-bob" } });
    expect(held(send())).toBe(true);
    expect(held(button("Accept"))).toBe(true);
    expect(held(button("Decline"))).toBe(false);
    expect(screen.getByText("The market has closed.")).toBeTruthy();
  });
});
