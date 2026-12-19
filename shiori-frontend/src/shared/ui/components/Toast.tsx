import { X } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ToastContext } from "../toastContext";
import type { ToastInput } from "../toastContext";
import Notice from "./Notice";

interface Item extends ToastInput {
  id: number;
}

const LIFETIME_MS = 6000;

/** Provides `useToast().push(...)`. Toasts are polite live-region messages that dismiss themselves and can be closed. */
export const ToastProvider = ({ children }: { children: ReactNode }) => {
  const [items, setItems] = useState<Item[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setItems((all) => all.filter((t) => t.id !== id)), []);

  const push = useCallback(
    (toast: ToastInput) => {
      const id = nextId.current++;
      setItems((all) => [...all.slice(-2), { ...toast, id }]);
      window.setTimeout(() => dismiss(id), LIFETIME_MS);
    },
    [dismiss],
  );

  const api = useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-4 bottom-4 z-[60] flex flex-col items-stretch gap-2 md:inset-x-auto md:right-4 md:w-96"
      >
        {items.map((t) => (
          <div key={t.id} className="motion-rise pointer-events-auto relative shadow-[var(--shadow-float)] rounded-panel">
            <Notice
              tone={t.tone ?? "info"}
              title={t.message}
              action={
                <button
                  type="button"
                  onClick={() => dismiss(t.id)}
                  aria-label="Dismiss"
                  className="-m-2 inline-flex size-11 items-center justify-center rounded-control text-muted hover:bg-[color-mix(in_srgb,var(--text)_8%,transparent)] md:size-8"
                >
                  <X size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              }
            >
              {t.detail}
            </Notice>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
};

export default ToastProvider;
