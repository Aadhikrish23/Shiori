import type { ReactNode } from "react";
import { cn } from "../cn";

type Tone = "neutral" | "accent" | "ok" | "warn" | "danger";
/** Colour names used by earlier pages; they map onto the tones. */
type LegacyVariant = "blue" | "green" | "gray" | "red";

interface Props {
  /** Text of the badge. Either `label` or `children`. */
  label?: string;
  children?: ReactNode;
  tone?: Tone;
  /** @deprecated use `tone`. */
  variant?: LegacyVariant;
  className?: string;
}

const legacy: Record<LegacyVariant, Tone> = { blue: "accent", green: "ok", gray: "neutral", red: "danger" };

const tones: Record<Tone, string> = {
  neutral: "bg-rail text-muted border-line",
  accent: "bg-accent-soft text-accent border-transparent",
  ok: "bg-ok-soft text-ok border-transparent",
  warn: "bg-warn-soft text-warn border-transparent",
  danger: "bg-danger-soft text-danger border-transparent",
};

/** Short status or category text. The text carries the meaning; the tone only helps scanning. */
const Badge = ({ label, children, tone, variant = "gray", className }: Props) => (
  <span
    className={cn(
      "inline-flex h-5 items-center rounded-control border px-2 text-xs font-medium whitespace-nowrap",
      tones[tone ?? legacy[variant]],
      className,
    )}
  >
    {children ?? label}
  </span>
);

export default Badge;
