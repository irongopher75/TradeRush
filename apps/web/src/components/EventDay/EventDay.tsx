import { useEffect, useRef, useState } from "react";
import {
  FEATURE_OPENS_IN,
  GROUP_MAX_MEMBERS,
  INTEREST_RATE,
  LOAN_LIMIT,
  ROUND_BLOCKS,
  ROUND_BLOCK_MS,
  ROUND_BREAK_MS,
  ROUND_INTERMISSION_MS,
  ROUND_SESSIONS,
  SHORT_LIMIT,
} from "@trade-rush/shared";
import { formatRupees } from "../../lib/format";
import { prefersReducedMotion } from "../../lib/motion";
import styles from "./EventDay.module.css";

/** One block of the strip is as long as a break. */
const BLOCK_MS = ROUND_BREAK_MS;
const TRADING = ROUND_BLOCK_MS / BLOCK_MS;
const SESSION = ROUND_BLOCKS * TRADING + (ROUND_BLOCKS - 1);
const INTERVAL = ROUND_INTERMISSION_MS / BLOCK_MS;
const TOTAL = ROUND_SESSIONS * SESSION + (ROUND_SESSIONS - 1) * INTERVAL;
/** Every seventh block of a session: six of trading, then a break. */
const isBreak = (index: number) => index % (TRADING + 1) === TRADING;
const minutes = (blocks: number) => (blocks * BLOCK_MS) / 60_000;

const OPENS: { session: 1 | 2 | 3; name: string; text: string }[] = [
  {
    session: 1,
    name: "Market and limit orders",
    text: "Trade now at the best price, or name your price and wait for it.",
  },
  {
    session: 1,
    name: "News",
    text: "Posted by the organizers. What it does to a price is up to the teams.",
  },
  { session: 1, name: "Two bots", text: "One follows a 1% move. The other trades against it." },
  {
    session: FEATURE_OPENS_IN.rumours,
    name: "Rumours",
    text: "News nobody has confirmed. It moves a price only if teams act on it.",
  },
  {
    session: FEATURE_OPENS_IN.dividends,
    name: "Dividends",
    text: "Cash paid for every share you hold.",
  },
  {
    session: FEATURE_OPENS_IN.loans,
    name: "Loans",
    text: `Up to ${formatRupees(LOAN_LIMIT)} from the organizers, at ${INTEREST_RATE * 100}% interest.`,
  },
  {
    session: FEATURE_OPENS_IN.shorting,
    name: "Short selling",
    text: `Sell shares you don't own and buy them back later, up to ${formatRupees(SHORT_LIMIT)}.`,
  },
  {
    session: FEATURE_OPENS_IN.mergers,
    name: "Mergers",
    text: `Up to ${GROUP_MAX_MEMBERS} teams join during a break and trade one shared account. If you split, value is divided by contribution.`,
  },
];

/** The schedule drawn to scale. It fills as the visitor scrolls past it. */
export function EventDay() {
  const day = useRef<HTMLDivElement>(null);
  const [filled, setFilled] = useState(TOTAL);

  useEffect(() => {
    const read = () => {
      const { top, height } = day.current!.getBoundingClientRect();
      const { innerHeight } = window;
      const passed = (innerHeight * 0.82 - top) / (height + innerHeight * 0.12);
      setFilled(
        prefersReducedMotion() ? TOTAL : Math.round(TOTAL * Math.min(1, Math.max(0, passed))),
      );
    };
    read();
    window.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => {
      window.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, []);

  const strip = (from: number, count: number, interval = false) => (
    <div className={styles.strip} data-strip aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <span
          key={index}
          data-filled={from + index < filled || undefined}
          data-now={(from + index === filled - 1 && filled < TOTAL) || undefined}
          data-break={(!interval && isBreak(index)) || undefined}
          data-interval={interval || undefined}
        />
      ))}
    </div>
  );

  return (
    <section id="day" className={styles.section}>
      <div className={styles.intro}>
        <h2 className={styles.heading}>Each session adds something new to trade with.</h2>
        <p>
          One block is {minutes(1)} minutes. Outlined blocks are the short breaks. With kickoff and
          wrap-up the event runs about four hours, and your cash, shares and prices carry over
          throughout.
        </p>
      </div>
      <div ref={day} className={styles.day} data-day>
        {Array.from({ length: ROUND_SESSIONS }, (_, index) => {
          const from = index * (SESSION + INTERVAL);
          const isLast = index === ROUND_SESSIONS - 1;
          return [
            <div key={index} className={styles.session}>
              {strip(from, SESSION)}
              <div className={styles.about} data-reached={filled > from || undefined}>
                <h3>Session {index + 1}</h3>
                <p>
                  {minutes(SESSION)} minutes{isLast && ", then the closing bell"}
                </p>
                <dl>
                  {OPENS.filter(({ session }) => session === index + 1).map(({ name, text }) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{text}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>,
            !isLast && (
              <div key={`${index}-interval`} className={styles.interval}>
                {strip(from + SESSION, INTERVAL, true)}
                <p>{minutes(INTERVAL)} minute interval</p>
              </div>
            ),
          ];
        })}
      </div>
    </section>
  );
}
