import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { TeamRow } from "@trade-rush/shared";
import { TeamsTable } from "./TeamsTable";

const team = (name: string, extra: Partial<TeamRow> = {}): TeamRow => ({
  entityId: name.toLowerCase(),
  name,
  netValue: 100000,
  cash: 100000,
  debt: 0,
  ratio: null,
  inCall: false,
  group: null,
  captain: false,
  ...extra,
});

const teams: TeamRow[] = [
  team("Bulls", { netValue: 152340.5, cash: 40210, debt: 25000, ratio: 2.4, group: "Bulls and Lions", captain: true }),
  team("Lions", { netValue: 152340.5, cash: 40210, debt: 25000, ratio: 2.4, group: "Bulls and Lions" }),
  team("Bears", { netValue: 81250.75, cash: 1200, debt: 60000, ratio: 1.32, inCall: true }),
];
// From the rank, so "Lions" does not also find the row of the group "Bulls and Lions".
const row = (name: string) => screen.getByRole("row", { name: new RegExp(`^\\d+\\s?${name}\\b`) });

describe("TeamsTable", () => {
  it("lists every team in the order given, ranked, with right-aligned figures", () => {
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
      "2Lions",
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
    const many = Array.from({ length: 50 }, (_, index) => team(`Team ${index + 1}`, { netValue: 100000 - index }));
    render(<TeamsTable teams={many} live />);

    expect(screen.getAllByRole("rowheader")).toHaveLength(50);
    expect(screen.getByText("Team 50").closest("tr")).toHaveTextContent("50Team 50");
  });
});
