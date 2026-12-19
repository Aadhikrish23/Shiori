import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "../cn";

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: ReactNode;
  /** Buttons row, aligned right. */
  footer?: ReactNode;
  /** "drawer" slides in from the left (used for the phone navigation). */
  variant?: "center" | "drawer";
  /** Hide the visible title (it still labels the dialog for screen readers). */
  hideTitle?: boolean;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Accessible modal: role="dialog" + aria-modal, labelled by its title, focus moves in on open, Tab stays inside,
 * Esc and the scrim close it, focus returns to what opened it, and the page behind does not scroll.
 */
const Dialog = ({ open, onClose, title, description, children, footer, variant = "center", hideTitle }: Props) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current!;
    const items = () => Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));

    (items().find((el) => el.dataset.autofocus !== undefined) ?? items()[0] ?? panel).focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const list = items();
      if (list.length === 0) {
        e.preventDefault();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !panel.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !panel.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };

    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const drawer = variant === "drawer";

  return createPortal(
    <div className="fixed inset-0 z-50">
      <div className="motion-fade absolute inset-0 bg-[var(--scrim)]" onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cn(
          "absolute flex flex-col border border-line bg-surface shadow-[var(--shadow-float)]",
          drawer
            ? "motion-slide-in inset-y-0 left-0 w-72 max-w-[85vw] rounded-r-panel border-l-0"
            : "motion-rise left-1/2 top-[max(1rem,10vh)] max-h-[85vh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-panel",
        )}
      >
        <div className={cn("flex items-start justify-between gap-3 px-5", drawer && hideTitle ? "absolute right-1 top-1 z-10 px-0 pt-0" : "pb-2 pt-5")}>
          <h2 id={titleId} className={cn("text-lg", hideTitle && "sr-only")}>
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2 -mt-1 inline-flex size-11 items-center justify-center rounded-control text-muted hover:bg-[color-mix(in_srgb,var(--text)_8%,transparent)] md:size-8"
          >
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        {description && (
          <p id={descId} className="px-5 text-base text-muted">
            {description}
          </p>
        )}
        <div className={cn("min-h-0 flex-1 overflow-y-auto", drawer ? "" : "px-5 py-4")}>{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
};

export default Dialog;
