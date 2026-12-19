import type { LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "../cn";

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> {
  icon: LucideIcon;
  /** What it does, naming what it does it to ("Archive Invoice 2214"). Icon-only buttons have no other name. */
  label: string;
  /** Fills the icon (a star that is set). The state belongs in `label` too ("Unstar ..."). */
  filled?: boolean;
  /** Blocks clicks and shows it is working, without dropping focus. */
  busy?: boolean;
}

/** A square icon-only button: 44 px on phones, 32 px from 768 px up. The label is its accessible name and tooltip. */
const IconButton = ({ icon: Icon, label, filled, busy, className, type = "button", onClick, ...rest }: Props) => (
  <button
    type={type}
    aria-label={label}
    title={label}
    aria-busy={busy || undefined}
    onClick={busy ? (e) => e.preventDefault() : onClick}
    className={cn(
      "inline-flex size-11 shrink-0 items-center justify-center rounded-control border border-transparent text-muted select-none md:size-8",
      "transition-[background-color,color] duration-[120ms] ease-out-soft hover:bg-[color-mix(in_srgb,var(--text)_8%,transparent)] hover:text-ink",
      "aria-busy:cursor-progress aria-busy:opacity-60 disabled:cursor-not-allowed disabled:opacity-50",
      className,
    )}
    {...rest}
  >
    <Icon size={18} strokeWidth={1.75} aria-hidden="true" className={cn(filled && "fill-current text-accent")} />
  </button>
);

export default IconButton;
