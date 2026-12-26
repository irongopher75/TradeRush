import { describe, expect, it } from "vitest";
import type { TeamRow } from "@trade-rush/shared";
import { standingsCsv } from "./standingsCsv";

const team = (extra: Partial<TeamRow> = {}): TeamRow => ({
  rank: 1,
  entityId: "e1",
  name: "Bulls",
  netValue: 100280.5,
  cash: 0,
  debt: 0,
  ratio: null,
  inCall: false,
  group: null,
  groupValue: null,
  captain: false,
  suspended: false,
  ...extra,
});
const lines = (csv: string) => csv.replace("\uFEFF", "").split("\r\n");

describe("standingsCsv", () => {
  it("writes one line per team in the order given, with plain figures a spreadsheet can add up", () => {
    const csv = standingsCsv([
      team(),
      team({ rank: 2, name: "Lions", netValue: 100140, group: "Group of Lions", groupValue: 500700, suspended: true }),
    ]);
    expect(lines(csv)).toEqual([
      "Rank,Team,Net value (INR),Group,Group net value (INR),Suspended",
      "1,Bulls,100280.50,,,No",
      "2,Lions,100140.00,Group of Lions,500700.00,Yes",
      "",
    ]);
  });

  it("starts with a byte order mark, so names in other scripts open correctly", () => {
    expect(standingsCsv([team({ name: "शेर" })])).toMatch(/^\uFEFFRank.*शेर/s);
  });

  it("keeps commas, quotes and line breaks of a name inside its cell", () => {
    expect(standingsCsv([team({ name: 'A "B", C' })])).toContain('1,"A ""B"", C",');
  });

  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "\t=1"])("never lets the name %j run as a formula", (name) => {
    expect(standingsCsv([team({ name })])).toContain(`1,'${name},`);
  });
});
