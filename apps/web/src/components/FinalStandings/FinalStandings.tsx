import type { FinalStandings as Result } from "@trade-rush/shared";
import { Button, Card } from "@trade-rush/ui";
import { formatTime } from "../../lib/format";
import { standingsCsv } from "../../lib/standingsCsv";
import styles from "./FinalStandings.module.css";

/** Swedish dates are written year first, as a file name sorts. */
const fileDate = new Intl.DateTimeFormat("sv-SE");

function download({ at, teams }: Result) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([standingsCsv(teams)], { type: "text/csv;charset=utf-8" }));
  link.download = `trade-rush-standings-${fileDate.format(at)}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** The result of the event, as the closing bell saved it. */
export function FinalStandings({ result }: { result: Result }) {
  return (
    <Card title="Final standings">
      <p className={styles.saved}>
        Saved at the closing bell, {formatTime(result.at)}. Nothing that has changed since is counted.
      </p>
      <Button variant="primary" onClick={() => download(result)}>
        Download as CSV
      </Button>
    </Card>
  );
}
