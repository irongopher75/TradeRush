import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CompanyList, type CompanyListProps, type CompanyRow } from "./CompanyList";

const company = (id: string, name: string, openingPrice: number, lastPrice: number) =>
  ({
    id,
    symbol: id.toUpperCase(),
    name,
    sector: `${name} sector`,
    risk: "low",
    profile: "",
    openingPrice,
    lastPrice,
    halt: null,
  }) satisfies CompanyRow;

const rows = [
  company("nexo", "Nexora", 200, 210),
  company("apex", "Apex", 180, 171),
  company("crst", "Crest", 90, 90),
];
const props: CompanyListProps = {
  rows,
  error: null,
  selectedId: "apex",
  live: true,
  onSelect: () => {},
  onRetry: () => {},
};
const list = (changes: Partial<CompanyListProps> = {}) => <CompanyList {...props} {...changes} />;
const row = (name: string) => screen.getByRole("button", { name: new RegExp(name) });

describe("CompanyList", () => {
  it("shows each company's name, sector, last price and change since opening", () => {
    render(list());

    expect(screen.getByRole("region", { name: "Companies" })).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(3);
    expect(row("Nexora")).toHaveTextContent("Nexora sector");
    expect(row("Nexora")).toHaveTextContent("₹210.00");
    expect(screen.getByText("+5.00%")).toHaveAttribute("data-trend", "up");
    expect(screen.getByText("-5.00%")).toHaveAttribute("data-trend", "down");
    expect(screen.getByText("0.00%")).toHaveAttribute("data-trend", "flat");
  });

  it("marks a halted company with when it resumes on this device's clock, in place of its sector", () => {
    const at = new Date(2026, 0, 5, 14, 5).getTime();
    const halted = { ...rows[0]!, halt: { stockId: "nexo", until: at + 2000, reason: "breaker" as const } };
    render(list({ rows: [halted, rows[1]!], clockOffset: 2000 }));

    expect(row("Nexora")).toHaveTextContent("Halted until 14:05");
    expect(row("Nexora")).not.toHaveTextContent("Nexora sector");
    expect(row("Apex")).not.toHaveTextContent("Halted");
  });

  it("marks an open-ended halt as Halted", () => {
    const halted = { ...rows[0]!, halt: { stockId: "nexo", until: null, reason: "manual" as const } };
    render(list({ rows: [halted] }));
    expect(row("Nexora")).toHaveTextContent("Halted");
    expect(row("Nexora")).not.toHaveTextContent("Halted until");
  });

  it("colors a change too small to show as no change", () => {
    render(list({ rows: [company("medi", "Medivanta", 220, 220.01)] }));
    expect(screen.getByText("0.00%")).toHaveAttribute("data-trend", "flat");
  });

  it("marks only the selected company as current", () => {
    render(list());

    expect(row("Apex")).toHaveAttribute("aria-current", "true");
    expect(row("Nexora")).not.toHaveAttribute("aria-current");
    expect(row("Crest")).not.toHaveAttribute("aria-current");
  });

  it("selects a company by its id, by pointer or keyboard", async () => {
    const onSelect = vi.fn();
    render(list({ onSelect }));

    await userEvent.click(row("Nexora"));
    row("Crest").focus();
    await userEvent.keyboard("{Enter}");

    expect(onSelect.mock.calls).toEqual([["nexo"], ["crst"]]);
  });

  it("holds the place of a price not yet known, and does not flash it in", () => {
    const { rerender } = render(list({ rows: [{ ...rows[0]!, lastPrice: null }] }));
    expect(row("Nexora")).toHaveTextContent("Loading");
    expect(row("Nexora")).not.toHaveTextContent("₹");
    expect(row("Nexora")).not.toHaveTextContent("%");

    rerender(list({ rows: [rows[0]!] }));

    expect(screen.getByText("₹210.00")).not.toHaveAttribute("data-flash");
  });

  it("flashes a price that moves", () => {
    const { rerender } = render(list());
    expect(screen.getByText("₹210.00")).not.toHaveAttribute("data-flash");

    rerender(list({ rows: [{ ...rows[0]!, lastPrice: 208 }] }));

    expect(screen.getByText("₹208.00")).toHaveAttribute("data-flash", "down");
  });

  it("holds its place while loading", () => {
    render(list({ rows: null }));

    expect(screen.getByRole("list")).toHaveAttribute("aria-busy", "true");
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("announces why the companies could not be loaded", () => {
    render(list({ rows: null, error: "Cannot reach the server. Check your connection." }));

    expect(screen.getByRole("alert")).toHaveTextContent("Cannot reach the server.");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("offers another try with the reason", async () => {
    const onRetry = vi.fn();
    render(list({ rows: null, error: "Cannot reach the server.", onRetry }));

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("says when there are no companies", () => {
    render(list({ rows: [] }));
    expect(screen.getByText("No companies yet.")).toBeInTheDocument();
  });

  it("moves to the heading when Try again goes away", async () => {
    const { rerender } = render(list({ rows: null, error: "Cannot reach the server." }));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    rerender(list({ rows: null }));

    expect(screen.getByRole("heading", { name: "Companies" })).toHaveFocus();
  });

  it("labels its prices when they are not live", () => {
    const { rerender } = render(list());
    expect(screen.queryByText("Not live")).not.toBeInTheDocument();

    rerender(list({ live: false }));

    expect(screen.getByRole("region", { name: "Companies" })).toHaveTextContent("Not live");
  });

  it("does not call prices stale before there are any", () => {
    render(list({ live: false, rows: [{ ...rows[0]!, lastPrice: null }] }));
    expect(screen.queryByText("Not live")).not.toBeInTheDocument();
  });
});
