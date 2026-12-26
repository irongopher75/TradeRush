import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FinalStandings as Result } from "@trade-rush/shared";
import { formatTime } from "../../lib/format";
import { FinalStandings } from "./FinalStandings";

const at = new Date(2026, 0, 9, 17, 4).getTime();
const result: Result = {
  at,
  teams: [
    { rank: 1, entityId: "e1", name: "Bulls", netValue: 100280, cash: 0, debt: 0, ratio: null, inCall: false, group: null, groupValue: null, captain: false, suspended: false },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("FinalStandings", () => {
  it("says when they were saved and that nothing since counts", () => {
    render(<FinalStandings result={result} />);
    expect(screen.getByRole("region", { name: "Final standings" })).toHaveTextContent(
      `Saved at the closing bell, ${formatTime(at)}. Nothing that has changed since is counted.`,
    );
  });

  it("downloads them as a dated CSV file", async () => {
    const files: Blob[] = [];
    vi.stubGlobal("URL", { createObjectURL: (file: Blob) => (files.push(file), "blob:standings"), revokeObjectURL: vi.fn() });
    const clicked: { href: string; name: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, name: this.download });
    });
    render(<FinalStandings result={result} />);

    await userEvent.click(screen.getByRole("button", { name: "Download as CSV" }));

    expect(clicked).toEqual([{ href: "blob:standings", name: "trade-rush-standings-2026-01-09.csv" }]);
    expect(files[0]!.type).toBe("text/csv;charset=utf-8");
    expect(files[0]!.size).toBeGreaterThan(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:standings");
  });
});
