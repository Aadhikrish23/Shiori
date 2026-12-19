import { ChevronDown } from "lucide-react";
import { cn } from "../../../shared/ui/cn";

interface Props {
  /** The id of the panel this opens (aria-controls). */
  controls: string;
  open: boolean;
  onToggle: () => void;
  label: string;
  /** What is chosen inside, so closing the panel does not hide the state of the list ("All", "2 of 3", "1 on"). */
  summary: string;
}

/** Opens and closes a group of controls on phones. From 640 px the panel is always shown and the toggle is hidden. */
const PanelToggle = ({ controls, open, onToggle, label, summary }: Props) => (
  <button
    type="button"
    aria-expanded={open}
    aria-controls={controls}
    onClick={onToggle}
    className="inline-flex h-11 min-w-0 items-center justify-between gap-2 rounded-control border border-line-strong bg-surface px-3 text-base font-medium text-ink transition-colors duration-[120ms] ease-out-soft hover:bg-[color-mix(in_srgb,var(--text)_6%,var(--card))]"
  >
    <span className="flex min-w-0 items-baseline gap-2">
      <span>{label}</span>
      <span className="truncate text-sm font-normal text-muted">{summary}</span>
    </span>
    <ChevronDown
      size={16}
      strokeWidth={1.75}
      aria-hidden="true"
      className={cn("shrink-0 transition-transform duration-[160ms] ease-out-soft", open && "rotate-180")}
    />
  </button>
);

export default PanelToggle;
