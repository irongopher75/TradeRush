import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SUSPEND_WORD } from "@trade-rush/shared";
import type { TeamRow } from "@trade-rush/shared";
import { TeamsTable } from "./TeamsTable";

const team = (name: string, extra: Partial<TeamRow> = {}): TeamRow => ({
  rank: 1,
  entityId: name.toLowerCase(),
  name,
  netValue: 100000,
  cash: 100000,
  debt: 0,
  ratio: null,
  inCall: false,
  group: null,
  groupValue: null,
  captain: false,
  suspended: false,
  ...extra,
});

const teams: TeamRow[] = [
  team("Bulls", { netValue: 152340.5, cash: 40210, debt: 25000, ratio: 2.4, group: "Bulls and Lions", captain: true }),
  team("Lions", { rank: 1, netValue: 152340.5, cash: 40210, debt: 25000, ratio: 2.4, group: "Bulls and Lions" }),
  team("Bears", { rank: 3, netValue: 81250.75, cash: 1200, debt: 60000, ratio: 1.32, inCall: true }),
];
// From the rank, so "Lions" does not also find the row of the group "Bulls and Lions".
const row = (name: string) => screen.getByRole("row", { name: new RegExp(`^\\d+\\s?${name}\\b`) });

describe("TeamsTable", () => {
  it("lists every team in the order given, equal values sharing a rank, with right-aligned figures", () => {
    render(<TeamsTable teams={teams} live />);

    expect(screen.getByRole("region", { name: "Teams" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Team",
      "Group",
      "Net value",
      "Cash",
      "Loan",
      "Margin ratio",
    ]);
    expect(screen.getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual([
      "1Bulls",
      "1Lions",
      "3BearsMargin call",
    ]);
    expect(
      within(row("Bulls"))
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["Bulls and LionsCaptain", "₹1,52,340.50", "₹40,210.00", "₹25,000.00", "2.40×"]);
  });

  it("marks a team in a margin call in the warning colour, with words as well as colour", () => {
    render(<TeamsTable teams={teams} live />);

    expect(row("Bears")).toHaveAttribute("data-call", "true");
    expect(within(row("Bears")).getByText("Margin call")).toBeInTheDocument();
    expect(row("Lions")).not.toHaveAttribute("data-call");
  });

  it("says a team with nothing borrowed has no loan, and one on its own has no group", () => {
    render(<TeamsTable teams={[team("Hawks")]} live />);

    const cells = within(row("Hawks")).getAllByRole("cell");
    expect(cells[0]).toHaveTextContent("On its own");
    expect(cells[3]).toHaveTextContent("₹0.00");
    expect(cells[4]).toHaveTextContent("No loan");
    expect(within(row("Hawks")).queryByText("Captain")).not.toBeInTheDocument();
  });

  it("says a group member is shown with its own share, only while there is a group", () => {
    const note = "A team in a group is shown with its own share of the group's money.";
    const { rerender } = render(<TeamsTable teams={teams} live />);
    expect(screen.getByText(note)).toBeInTheDocument();
    rerender(<TeamsTable teams={[team("Hawks")]} live />);
    expect(screen.queryByText(note)).not.toBeInTheDocument();
  });

  it("holds the places of the rows and says Loading once before the first snapshot", () => {
    render(<TeamsTable teams={null} live />);

    expect(screen.getByRole("table", { name: "Teams" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getAllByText("Loading").length).toBeGreaterThan(1);
    expect(screen.getAllByText("Loading").filter((node) => !node.hasAttribute("aria-hidden"))).toHaveLength(1);
  });

  it("invites registration when no team has registered yet", () => {
    render(<TeamsTable teams={[]} live />);

    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByText(/No team has registered yet/)).toBeInTheDocument();
  });

  it("dims the figures and says they are the last ones received while offline", () => {
    render(<TeamsTable teams={teams} live={false} />);

    expect(screen.getByRole("table", { name: "Teams" }).closest("[data-live]")).toHaveAttribute("data-live", "false");
    expect(screen.getByText(/Offline\. These are the last figures received/)).toBeInTheDocument();
  });

  it("shows fifty teams, one row each", () => {
    const many = Array.from({ length: 50 }, (_, index) => team(`Team ${index + 1}`, { rank: index + 1, netValue: 100000 - index }));
    render(<TeamsTable teams={many} live />);

    expect(screen.getAllByRole("rowheader")).toHaveLength(50);
    expect(screen.getByText("Team 50").closest("tr")).toHaveTextContent("50Team 50");
  });

  describe("suspending", () => {
    const send = () => vi.fn().mockResolvedValue({ ok: true, done: "Done." });

    it("shows no actions without send, and a Suspended badge on a suspended team", () => {
      render(<TeamsTable teams={[team("Bears", { suspended: true }), team("Lions")]} live />);

      expect(screen.queryByRole("button", { name: /Suspend|Reinstate/ })).not.toBeInTheDocument();
      expect(row("Bears")).toHaveTextContent("Suspended");
      expect(row("Lions")).not.toHaveTextContent("Suspended");
    });

    it("asks for the typed word, then suspends that team, and says what the server answered", async () => {
      const call = send();
      const user = userEvent.setup();
      render(<TeamsTable teams={[team("Bears"), team("Lions")]} live send={call} />);

      await user.click(screen.getByRole("button", { name: "Suspend Bears" }));
      expect(screen.getByRole("group", { name: "Confirm suspending Bears" })).toBeInTheDocument();
      expect(call).not.toHaveBeenCalled();

      await user.type(screen.getByLabelText(`Type ${SUSPEND_WORD} to confirm`), SUSPEND_WORD);
      await user.click(screen.getByRole("button", { name: "Suspend team" }));

      expect(call).toHaveBeenCalledWith("admin:suspend", { teamName: "Bears", word: SUSPEND_WORD });
      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Done."));
      expect(screen.queryByRole("group", { name: /Confirm suspending/ })).not.toBeInTheDocument();
    });

    it("closes the question on Keep team without sending anything", async () => {
      const call = send();
      const user = userEvent.setup();
      render(<TeamsTable teams={[team("Bears")]} live send={call} />);

      await user.click(screen.getByRole("button", { name: "Suspend Bears" }));
      await user.click(screen.getByRole("button", { name: "Keep team" }));

      expect(screen.queryByRole("group", { name: /Confirm suspending/ })).not.toBeInTheDocument();
      expect(call).not.toHaveBeenCalled();
    });

    it("reinstates a suspended team at once, with no typed word", async () => {
      const call = send();
      const user = userEvent.setup();
      render(<TeamsTable teams={[team("Bears", { suspended: true })]} live send={call} />);

      await user.click(screen.getByRole("button", { name: "Reinstate Bears" }));

      expect(call).toHaveBeenCalledWith("admin:reinstate", { teamName: "Bears" });
    });

    it("shows the server's refusal as an alert", async () => {
      const call = vi.fn().mockResolvedValue({ ok: false, error: "Bears is in a group. Split the group first, then suspend." });
      const user = userEvent.setup();
      render(<TeamsTable teams={[team("Bears")]} live send={call} />);

      await user.click(screen.getByRole("button", { name: "Suspend Bears" }));
      await user.type(screen.getByLabelText(`Type ${SUSPEND_WORD} to confirm`), SUSPEND_WORD);
      await user.click(screen.getByRole("button", { name: "Suspend team" }));

      expect(await screen.findByRole("alert")).toHaveTextContent("Split the group first");
    });

    it("holds the action while offline, and says why", async () => {
      const call = send();
      const user = userEvent.setup();
      render(<TeamsTable teams={[team("Bears")]} live={false} send={call} />);

      await user.click(screen.getByRole("button", { name: "Suspend Bears" }));

      expect(screen.queryByRole("group", { name: /Confirm suspending/ })).not.toBeInTheDocument();
      expect(screen.getByText(/You are offline\. Teams can be suspended/)).toBeInTheDocument();
    });
  });
});
