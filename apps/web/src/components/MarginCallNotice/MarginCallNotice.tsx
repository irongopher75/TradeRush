import type { Company, ForcedFill, MarginCallNotice as Notice } from "@trade-rush/shared";
import { Button } from "@trade-rush/ui";
import { formatMoney, formatRatio, formatShares } from "../../lib/format";
import styles from "./MarginCallNotice.module.css";

export interface MarginCallNoticeProps {
  notice: Notice;
  /** To name the companies sold and bought back. */
  companies: Company[];
  onDismiss: (id: string) => void;
}

/** One margin call, as one sentence: every sale, every short bought back and the repayment. */
function callText(
  { repaid, sold, covered, ratioBefore, ratioAfter, finished }: Notice,
  companies: Company[],
) {
  const name = (stockId: string) => companies.find(({ id }) => id === stockId)?.name ?? stockId;
  const fill =
    (verb: string) =>
    ({ stockId, quantity, amount }: ForcedFill) =>
      `${verb} ${formatShares(quantity)} ${name(stockId)} for ${formatMoney(amount)}`;
  const steps = [
    ...sold.map(fill("sold")),
    ...covered.map(fill("bought back")),
    ...(repaid > 0 ? [`repaid ${formatMoney(repaid)}`] : []),
  ];
  const after = ratioAfter === null ? "no loan or short left" : formatRatio(ratioAfter);
  // A team is also told when its call starts with nothing to sell, or ends because prices moved.
  const none = finished
    ? "Margin call over: nothing was sold or repaid"
    : "Margin call: nothing could be sold or repaid yet";
  return [
    `${steps.length ? `Margin call: ${steps.join(", ")}` : none}.`,
    `Ratio ${formatRatio(ratioBefore)} → ${after}.`,
    ...(finished || !steps.length ? [] : ["More will be sold at the next check if needed."]),
  ].join(" ");
}

/** Announced once, as it arrives; the focus stays where it was. */
export function MarginCallNotice({ notice, companies, onDismiss }: MarginCallNoticeProps) {
  return (
    <div className={styles.notice}>
      <p role="alert">{callText(notice, companies)}</p>
      <Button variant="secondary" onClick={() => onDismiss(notice.id)}>
        Dismiss
      </Button>
    </div>
  );
}
