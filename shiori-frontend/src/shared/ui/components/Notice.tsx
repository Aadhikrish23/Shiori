import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../cn";

type Tone = "info" | "ok" | "warn" | "danger";

interface Props {
  tone?: Tone;
  /** Short statement of what happened. */
  title?: string;
  /** What to do next. */
  children?: ReactNode;
  /** An action, usually a Button size="sm". */
  action?: ReactNode;
  className?: string;
  /** Set to false when an enclosing live region already announces this notice (toasts). Default true. */
  announce?: boolean;
  /** Announce at once (role="alert") even though the tone is not danger: a warning the person must act on. */
  urgent?: boolean;
}

const styles: Record<Tone, { box: string; icon: ReactNode }> = {
  info: { box: "bg-surface border-line-strong", icon: <Info size={16} strokeWidth={1.75} className="text-accent" /> },
  ok: { box: "bg-ok-soft border-transparent", icon: <CheckCircle2 size={16} strokeWidth={1.75} className="text-ok" /> },
  warn: { box: "bg-warn-soft border-transparent", icon: <AlertTriangle size={16} strokeWidth={1.75} className="text-warn" /> },
  danger: { box: "bg-danger-soft border-transparent", icon: <XCircle size={16} strokeWidth={1.75} className="text-danger" /> },
};

/** Inline message that stays in the page flow. Errors (and `urgent` ones) use role="alert", everything else role="status". */
const Notice = ({ tone = "info", title, children, action, className, announce = true, urgent = false }: Props) => (
  <div
    role={announce ? (tone === "danger" || urgent ? "alert" : "status") : undefined}
    className={cn("flex items-start gap-3 rounded-panel border p-3 text-base", styles[tone].box, className)}
  >
    <span className="mt-0.5 shrink-0" aria-hidden="true">
      {styles[tone].icon}
    </span>
    <div className="min-w-0 flex-1">
      {title && <p className="font-semibold text-ink">{title}</p>}
      {children && <div className={cn("text-ink", title && "mt-0.5 text-muted")}>{children}</div>}
    </div>
    {action && <div className="shrink-0">{action}</div>}
  </div>
);

export default Notice;
