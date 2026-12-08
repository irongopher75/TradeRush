import type { ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant: "primary" | "secondary";
  /** The action is in flight: the button is disabled and marked busy. */
  pending?: boolean;
}

export function Button({ variant, pending, disabled, className, ...props }: ButtonProps) {
  return (
    <button
      {...props}
      className={[styles.button, styles[variant], pending && styles.pending, className]
        .filter(Boolean)
        .join(" ")}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
    />
  );
}
