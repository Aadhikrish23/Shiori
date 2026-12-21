import { X } from "lucide-react";
import { useContext, useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "../cn";
import { PluginContext } from "../../../plugin/PluginContext";

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: ReactNode;
  /** Buttons row, aligned right. */
  footer?: ReactNode;
  /** "drawer" slides in from the left (the phone navigation); "side" slides in from the right (a message). */
  variant?: "center" | "drawer" | "side";
  /** Width of a centred dialog: "md" 28rem (default), "lg" 36rem. */
  size?: "md" | "lg";
  /** Hide the visible title (it still labels the dialog for screen readers). */
  hideTitle?: boolean;
}

/**
 * What an open dialog freezes. Standalone: the page (<body> stops scrolling, #root is inert). Hosted: only the app's own
 * part of the host's page, because <body> and #root belong to the host: the app's scroll container stops scrolling and the
 * app's wrapper is inert (the dialog itself sits beside that wrapper, inside the app's root element).
 */
interface Scope {
  scroller: HTMLElement | null;
  inert: HTMLElement | null;
}

const scopeOf = (root: HTMLElement | null | undefined): Scope =>
  root === undefined
    ? { scroller: document.body, inert: document.getElementById("root") }
    : {
        scroller: root?.querySelector<HTMLElement>("[data-shiori-scroll]") ?? null,
        inert: root?.querySelector<HTMLElement>(":scope > [data-shiori-app]") ?? null,
      };

// Open dialogs, bottom to top. Only the top one reacts to keys; the ones below it and the app root are inert.
const stack: HTMLElement[] = [];
let locked: (Scope & { savedOverflow: string }) | null = null;

const pushDialog = (el: HTMLElement, scope: Scope) => {
  if (stack.length === 0) {
    locked = { ...scope, savedOverflow: scope.scroller?.style.overflow ?? "" };
    if (scope.scroller) scope.scroller.style.overflow = "hidden";
    scope.inert?.setAttribute("inert", "");
  } else {
    stack[stack.length - 1].inert = true;
  }
  stack.push(el);
};

const popDialog = (el: HTMLElement) => {
  const i = stack.indexOf(el);
  if (i === -1) return;
  stack.splice(i, 1);
  if (stack.length === 0) {
    if (locked?.scroller) locked.scroller.style.overflow = locked.savedOverflow;
    locked?.inert?.removeAttribute("inert");
    locked = null;
  } else if (i === stack.length) {
    stack[stack.length - 1].inert = false;
  }
};

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Accessible modal: role="dialog" + aria-modal, labelled by its title, focus moves in on open, Tab stays inside,
 * Esc and the scrim close it, focus returns to what opened it, and the page behind does not scroll.
 */
const Dialog = ({ open, onClose, title, description, children, footer, variant = "center", size = "md", hideTitle }: Props) => {
  const layerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const descId = useId();
  // undefined: the standalone app, which owns the page. Otherwise the element the hosted app lives in (see PluginEnv.root).
  const root = useContext(PluginContext).root;

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const layer = layerRef.current!;
    const panel = panelRef.current!;
    const items = () => Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));

    pushDialog(layer, scopeOf(root));
    (items().find((el) => el.dataset.autofocus !== undefined) ?? items()[0] ?? panel).focus();

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== layer) return; // a dialog opened above this one owns the keyboard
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
      // The panel itself (tabIndex -1, reachable by clicking empty space) counts as "before the first" control.
      if (e.shiftKey && (active === first || active === panel || !panel.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || active === panel || !panel.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };

    // Standalone: any key on the page. Hosted: only keys that happen inside the app, so the host's own keys are never swallowed.
    const keyScope: EventTarget = root ?? document;
    keyScope.addEventListener("keydown", onKey as EventListener, true);
    return () => {
      keyScope.removeEventListener("keydown", onKey as EventListener, true);
      popDialog(layer);
      previous?.focus?.();
    };
  }, [open, root]);

  if (!open) return null;

  const drawer = variant === "drawer";
  const side = variant === "side";

  return createPortal(
    <div ref={layerRef} className="fixed inset-0 z-50">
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
            : side
              ? "motion-slide-in-right inset-y-0 right-0 w-full max-w-2xl border-y-0 border-r-0 md:rounded-l-panel"
              : cn(
                  "motion-rise left-1/2 top-[max(1rem,10vh)] max-h-[85vh] w-[calc(100%-2rem)] -translate-x-1/2 rounded-panel",
                  size === "lg" ? "max-w-xl" : "max-w-md",
                ),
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
        <div className={cn("min-h-0 flex-1 overflow-y-auto", variant === "center" && "px-5 py-4")}>{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>,
    root ?? document.body,
  );
};

export default Dialog;
