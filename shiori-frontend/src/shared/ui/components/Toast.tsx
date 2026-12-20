import { X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ToastContext } from "../toastContext";
import type { ToastInput } from "../toastContext";
import Notice from "./Notice";

interface Item extends ToastInput {
  id: number;
}

const LIFETIME_MS = 6000;

const ToastItem = ({ toast, onDismiss }: { toast: Item; onDismiss: (id: number) => void }) => {
  const [paused, setPaused] = useState(false);

  // Auto-dismiss, paused while the pointer is over the toast or focus is inside it; resumes with a full lifetime.
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => onDismiss(toast.id), LIFETIME_MS);
    return () => window.clearTimeout(timer);
  }, [paused, toast.id, onDismiss]);

  return (
    <div
      className="motion-rise pointer-events-auto relative rounded-panel shadow-[var(--shadow-float)]"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Notice
        tone={toast.tone ?? "info"}
        title={toast.message}
        announce={false}
        action={
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss"
            className="-m-2 inline-flex size-11 items-center justify-center rounded-control text-muted hover:bg-[color-mix(in_srgb,var(--text)_8%,transparent)] md:size-8"
          >
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        }
      >
        {toast.detail}
      </Notice>
    </div>
  );
};

const regionClass =
  "pointer-events-none flex flex-col items-stretch gap-2 empty:hidden";

/**
 * Provides `useToast().push(...)`. Two live regions, so each toast is announced once: errors go to an assertive
 * alert region, everything else to a polite one. Toasts dismiss themselves (pausing on hover and focus) and can be closed.
 */
export const ToastProvider = ({ children }: { children: ReactNode }) => {
  const [items, setItems] = useState<Item[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setItems((all) => all.filter((t) => t.id !== id)), []);

  const push = useCallback((toast: ToastInput) => {
    const id = nextId.current++;
    setItems((all) => [...all.slice(-2), { ...toast, id }]);
  }, []);

  const api = useMemo(() => ({ push }), [push]);
  const errors = items.filter((t) => t.tone === "danger");
  const others = items.filter((t) => t.tone !== "danger");

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-4 bottom-4 z-[60] flex flex-col items-stretch gap-2 md:inset-x-auto md:right-4 md:w-96">
        <div role="alert" className={regionClass}>
          {errors.map((t) => (
            <ToastItem key={t.id} toast={t} onDismiss={dismiss} />
          ))}
        </div>
        <div aria-live="polite" className={regionClass}>
          {others.map((t) => (
            <ToastItem key={t.id} toast={t} onDismiss={dismiss} />
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
};

export default ToastProvider;
