import type { TeamRow } from "@trade-rush/shared";

const COLUMNS = ["Rank", "Team", "Net value (INR)", "Group", "Group net value (INR)", "Suspended"];

/**
 * A name as one cell. Teams choose their names, so one that a spreadsheet would run as a formula is
 * marked as text first.
 */
function text(name: string): string {
  const safe = /^[=+\-@\t\r]/.test(name) ? `'${name}` : name;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** The standings for a spreadsheet, in the order given. The first character tells it the text is UTF-8. */
export function standingsCsv(teams: TeamRow[]): string {
  const rows = teams.map(({ rank, name, netValue, group, groupValue, suspended }) =>
    [rank, text(name), netValue.toFixed(2), text(group ?? ""), groupValue?.toFixed(2) ?? "", suspended ? "Yes" : "No"].join(","),
  );
  return `\uFEFF${[COLUMNS.join(","), ...rows].join("\r\n")}\r\n`;
}
