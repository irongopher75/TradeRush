import {
  BREAKER_MOVE,
  FLOAT_CAP,
  FLOAT_CAP_MIN,
  ORDER_RATE_MAX,
  ORDER_RATE_WINDOW_MS,
} from "@trade-rush/shared";
import { HALT_RULE } from "../../lib/demoMarket";
import styles from "./GameRules.module.css";

const RULES = [
  {
    name: "Sudden moves",
    text: `An order more than ${BREAKER_MOVE * 100}% from the recent price is refused. ${HALT_RULE}`,
  },
  {
    name: "Holding limit",
    text: `${FLOAT_CAP * 100}% of a company or ${FLOAT_CAP_MIN} shares, whichever is more. A merged group counts as one team.`,
  },
  {
    name: "Order speed",
    text: `No more than ${ORDER_RATE_MAX} orders in ${ORDER_RATE_WINDOW_MS / 1000} seconds.`,
  },
  { name: "Who goes first", text: "The best price. At the same price, whoever ordered earlier." },
  {
    name: "Your own script",
    text: "Allowed. Write a program and let it trade for your team, within the same limits.",
  },
  { name: "Connection", text: "One live connection per team. A new login ends the old one." },
];

export function GameRules() {
  return (
    <section id="rules" className={styles.section}>
      <div className={styles.intro}>
        <h2 className={styles.heading}>Highest net value at the closing bell wins.</h2>
        <p className={styles.lead}>
          Net value is your cash plus your shares, minus what you have borrowed and what you have
          sold short. Shares count at their average price, not the last one. In a group, your own
          share of it counts.
        </p>
      </div>
      <dl className={styles.rules}>
        {RULES.map(({ name, text }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
