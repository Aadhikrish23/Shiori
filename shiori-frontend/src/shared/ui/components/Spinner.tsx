import { Loader2 } from "lucide-react";
import { cn } from "../cn";

interface Props {
  /** Visible text. Defaults to a screen-reader-only "Loading". Colour is inherited; add text-muted when standing alone. */
  label?: string;
  className?: string;
  size?: number;
}

/** Small inline spinner for button and inline waits. For content that is loading, prefer Skeleton. */
const Spinner = ({ label, className, size = 16 }: Props) => (
  <span role="status" className={cn("inline-flex items-center gap-2", className)}>
    <Loader2 size={size} strokeWidth={1.75} className="animate-spin" aria-hidden="true" />
    {label ? <span>{label}</span> : <span className="sr-only">Loading</span>}
  </span>
);

export default Spinner;
