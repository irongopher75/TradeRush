import type { Answer } from "./answer";
import styles from "./AnswerLine.module.css";

/** Always rendered, so what it comes to say is read out; its line is kept so nothing moves. */
export function AnswerLine({ answer }: { answer: Answer | undefined }) {
  return (
    <p role="status" className={styles.answer} data-tone={answer?.tone}>
      {answer?.tone === "lost" && <strong>Not confirmed. </strong>}
      {answer?.tone === "refused" && <strong>Refused. </strong>}
      {answer?.text}
    </p>
  );
}
