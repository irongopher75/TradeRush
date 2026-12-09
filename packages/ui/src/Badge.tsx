import type { ReactNode } from "react";
import styles from "./Badge.module.css";

export interface BadgeProps {
  tone: "neutral" | "warn";
  children: ReactNode;
}

export function Badge({ tone, children }: BadgeProps) {
  return <span className={`${styles.badge} ${styles[tone]}`}>{children}</span>;
}
