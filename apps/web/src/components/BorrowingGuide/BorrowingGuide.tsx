import { useState, type CSSProperties } from "react";
import { INTEREST_RATE, LOAN_LIMIT, MAINTENANCE_RATIO, STARTING_VALUE } from "@trade-rush/shared";
import { formatRupees } from "../../lib/format";
import styles from "./BorrowingGuide.module.css";

/** What one block, and one step of the slider, stands for. */
const STEP = 5000;
const FULL = STARTING_VALUE + LOAN_LIMIT;
const FIRST_LOAN = 60_000;

/** How far what you hold may fall before a margin call, for a loan the visitor chooses. */
export function BorrowingGuide() {
  const [loan, setLoan] = useState(FIRST_LOAN);
  const callBelow = MAINTENANCE_RATIO * loan;
  const fall = Math.round((1 - callBelow / (STARTING_VALUE + loan)) * 100);
  const line = loan
    ? `Borrow ${formatRupees(loan)} and a ${fall}% fall brings a margin call.`
    : "Borrow nothing and no fall brings a margin call.";
  const kindOf = (amount: number) => {
    if (amount < STARTING_VALUE) return "own";
    return amount < STARTING_VALUE + loan ? "borrowed" : "free";
  };

  return (
    <section id="borrowing" className={styles.section}>
      <h2 className={styles.heading}>{line}</h2>
      <div
        className={styles.bar}
        style={{ "--call": `${(callBelow / FULL) * 100}%` } as CSSProperties}
      >
        {loan > 0 && (
          <p className={styles.call}>
            <span>Margin call below {formatRupees(callBelow)}</span>
          </p>
        )}
        <div className={styles.strip} aria-hidden="true">
          {Array.from({ length: FULL / STEP }, (_, index) => (
            <span key={index} data-kind={kindOf(index * STEP)} />
          ))}
        </div>
      </div>
      <div className={styles.figures}>
        <p>
          <span className={styles.label}>Yours at the start</span>
          <span className={styles.amount}>{formatRupees(STARTING_VALUE)}</span>
        </p>
        <p>
          <label className={styles.label} htmlFor="loan">
            Borrowed (drag to change)
          </label>
          <span className={styles.amount}>{formatRupees(loan)}</span>
        </p>
      </div>
      <input
        id="loan"
        className={styles.slider}
        type="range"
        min={0}
        max={LOAN_LIMIT}
        step={STEP}
        value={loan}
        aria-valuetext={line}
        onChange={(event) => setLoan(Number(event.target.value))}
      />
      <p className={styles.note}>
        When what you hold falls below {MAINTENANCE_RATIO} times what you owe, that is a margin
        call: the system repays from your cash first, then sells your shares. Shares you have sold
        short count as money owed. The figures here leave out the {INTEREST_RATE * 100}% interest.
      </p>
    </section>
  );
}
