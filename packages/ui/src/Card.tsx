import { useId, type ReactNode, type Ref } from "react";
import styles from "./Card.module.css";

export interface CardProps {
  title?: string;
  /** Lets the caller move focus to the title. */
  titleRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}

export function Card({ title, titleRef, children }: CardProps) {
  const titleId = useId();
  return (
    <section className={styles.card} aria-labelledby={title ? titleId : undefined}>
      {title && (
        <h2
          id={titleId}
          ref={titleRef}
          tabIndex={titleRef ? -1 : undefined}
          className={styles.title}
        >
          {title}
        </h2>
      )}
      {children}
    </section>
  );
}
