import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../cn";

interface Props {
  icon?: LucideIcon;
  /** What is empty, in plain words: "No messages processed yet". */
  title: string;
  /** What to do about it. */
  children?: ReactNode;
  /** The next action, usually one Button. */
  action?: ReactNode;
  className?: string;
}

/** An empty list or screen. It says what is missing and offers the next step. */
const EmptyState = ({ icon: Icon, title, children, action, className }: Props) => (
  <div className={cn("flex flex-col items-start gap-3 rounded-panel border border-dashed border-line-strong p-6", className)}>
    {Icon && <Icon size={20} strokeWidth={1.75} className="text-faint" aria-hidden="true" />}
    <div className="max-w-prose">
      <h3 className="font-serif text-lg font-semibold">{title}</h3>
      {children && <p className="mt-1 text-base text-muted">{children}</p>}
    </div>
    {action}
  </div>
);

export default EmptyState;
