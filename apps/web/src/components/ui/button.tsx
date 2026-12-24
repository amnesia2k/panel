import type { ComponentProps } from "react";
import { cn } from "@/lib/cn";
import type { ButtonSize, ButtonVariant } from "./button-variants";

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  // Fill is signal-strong, not signal: white on light-theme signal is only 3.1:1.
  primary: "bg-signal-strong text-on-signal hover:opacity-90",
  outline: "border border-border bg-surface hover:bg-muted",
  ghost: "hover:bg-muted",
  // Background-coloured text: 6.1:1 on light danger, 7.6:1 on dark danger.
  danger: "bg-danger text-background hover:opacity-90",
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-sm",
  md: "h-10 px-4 text-sm",
  icon: "h-9 w-9",
};

interface ButtonProps extends ComponentProps<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows the pending label and blocks clicks while an action runs. */
  isPending?: boolean;
  pendingLabel?: string;
}

/** The one button. Pending state is announced, not just drawn. */
export function Button({
  variant = "primary",
  size = "md",
  isPending = false,
  pendingLabel,
  disabled,
  className,
  children,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || isPending}
      aria-busy={isPending || undefined}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-md font-medium transition-colors duration-(--duration-fast) active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50",
        VARIANT_CLASS[variant],
        SIZE_CLASS[size],
        className,
      )}
      {...props}
    >
      {isPending && pendingLabel ? pendingLabel : children}
    </button>
  );
}
