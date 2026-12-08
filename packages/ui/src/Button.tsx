import { forwardRef, type ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant: "primary" | "secondary";
  /** The action is in flight: the button is marked busy and does nothing. */
  pending?: boolean;
  /** Held: does nothing and reads as unavailable, but stays focusable, unlike `disabled`. */
  "aria-disabled"?: boolean | "true" | "false";
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, pending, disabled, className, onClick, "aria-disabled": ariaDisabled, ...props },
  ref,
) {
  // Held: unavailable but still focusable, so a reason beside it can be reached and read.
  const held = pending || ariaDisabled === true || ariaDisabled === "true";
  return (
    <button
      {...props}
      ref={ref}
      className={[styles.button, styles[variant], pending && styles.pending, className]
        .filter(Boolean)
        .join(" ")}
      // Never `disabled` while pending: a disabled button loses the focus it was just given.
      disabled={disabled && !pending}
      aria-disabled={held || undefined}
      aria-busy={pending || undefined}
      onClick={(event) => {
        // Preventing the default also keeps a pending or held submit button from submitting.
        if (held) event.preventDefault();
        else onClick?.(event);
      }}
    />
  );
});
