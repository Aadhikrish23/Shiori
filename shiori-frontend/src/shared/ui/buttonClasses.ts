import { cn } from "./cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-outline" | "danger-quiet";

const variants: Record<ButtonVariant, string> = {
  primary:
    "bg-accent text-accent-ink border border-transparent hover:bg-[color-mix(in_srgb,var(--accent)_86%,var(--text))]",
  secondary: "bg-surface text-ink border border-line-strong hover:bg-[color-mix(in_srgb,var(--text)_6%,var(--card))]",
  ghost: "bg-transparent text-ink border border-transparent hover:bg-[color-mix(in_srgb,var(--text)_8%,transparent)]",
  // A destructive action that is available but not the next step (Remove in a list); the filled danger is for confirming it.
  "danger-outline":
    "bg-surface text-danger border border-line-strong hover:bg-[color-mix(in_srgb,var(--danger)_8%,var(--card))]",
  // The same action at text weight from 640 px, where the row has the room for it: the outline appears on hover and focus.
  // Phones keep the outline, because a touch screen has no hover to reveal it.
  "danger-quiet":
    "bg-transparent text-danger border border-line-strong hover:border-line-strong hover:bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] sm:border-transparent focus-visible:border-line-strong",
  danger:
    "bg-danger text-danger-ink border border-transparent hover:bg-[color-mix(in_srgb,var(--danger)_86%,var(--text))]",
};

const sizes = {
  // 44 px touch targets on phones, compact from 768 px up
  sm: "h-11 px-3 text-sm md:h-8",
  md: "h-11 px-4 text-base md:h-9",
};

/** The class list of a Button, for links (react-router `Link`, `a`) that must look like one. */
export const buttonClasses = (variant: ButtonVariant = "primary", size: "sm" | "md" = "md", className?: string) =>
  cn(
    "inline-flex items-center justify-center gap-2 rounded-control font-medium whitespace-nowrap select-none",
    "transition-[background-color,border-color,color,transform] duration-[120ms] ease-out-soft active:translate-y-px",
    "disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress",
    sizes[size],
    variants[variant],
    className,
  );

