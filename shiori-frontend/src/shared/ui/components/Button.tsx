import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "../cn";
import Spinner from "./Spinner";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "danger-outline";

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  children: ReactNode;
  variant?: Variant;
  size?: "sm" | "md";
  /** Shows a spinner, sets aria-busy and blocks clicks. Keep the label: say what is happening in it. */
  loading?: boolean;
}

const variants: Record<Variant, string> = {
  primary:
    "bg-accent text-accent-ink border border-transparent hover:bg-[color-mix(in_srgb,var(--accent)_86%,var(--text))]",
  secondary: "bg-surface text-ink border border-line-strong hover:bg-[color-mix(in_srgb,var(--text)_6%,var(--card))]",
  ghost: "bg-transparent text-ink border border-transparent hover:bg-[color-mix(in_srgb,var(--text)_8%,transparent)]",
  // A destructive action that is available but not the next step (Remove in a list); the filled danger is for confirming it.
  "danger-outline":
    "bg-surface text-danger border border-line-strong hover:bg-[color-mix(in_srgb,var(--danger)_8%,var(--card))]",
  danger:
    "bg-danger text-danger-ink border border-transparent hover:bg-[color-mix(in_srgb,var(--danger)_86%,var(--text))]",
};

const sizes = {
  // 44 px touch targets on phones, compact from 768 px up
  sm: "h-11 px-3 text-sm md:h-8",
  md: "h-11 px-4 text-base md:h-9",
};

const Button = ({
  children,
  variant = "primary",
  size = "md",
  loading = false,
  disabled,
  className,
  type = "button",
  onClick,
  ...rest
}: Props) => (
  <button
    type={type}
    disabled={disabled}
    aria-busy={loading || undefined}
    // While loading the button stays enabled-looking (full-contrast label) but ignores clicks.
    onClick={loading ? (e) => e.preventDefault() : onClick}
    className={cn(
      "inline-flex items-center justify-center gap-2 rounded-control font-medium whitespace-nowrap select-none",
      "transition-[background-color,border-color,color,transform] duration-[120ms] ease-out-soft active:translate-y-px",
      "disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress",
      sizes[size],
      variants[variant],
      className,
    )}
    {...rest}
  >
    {loading && <Spinner decorative size={14} />}
    {children}
  </button>
);

export default Button;
