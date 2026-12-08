import { forwardRef, type ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant: "primary" | "secondary";
  /** The action is in flight: the button is marked busy and does nothing. */
  pending?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, pending, disabled, className, onClick, ...props },
  ref,
) {
  return (
    <button
      {...props}
      ref={ref}
      className={[styles.button, styles[variant], pending && styles.pending, className]
        .filter(Boolean)
        .join(" ")}
      // Never `disabled` while pending: a disabled button loses the focus it was just given.
      disabled={disabled && !pending}
      aria-disabled={pending || undefined}
      aria-busy={pending || undefined}
      onClick={(event) => {
        // Preventing the default also keeps a pending submit button from submitting.
        if (pending) event.preventDefault();
        else onClick?.(event);
      }}
    />
  );
});
