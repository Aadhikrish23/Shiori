import { createContext, useContext } from "react";

export type ToastTone = "info" | "ok" | "warn" | "danger";

export interface ToastInput {
  tone?: ToastTone;
  /** What happened, in the same words as the action that caused it ("Schedule saved"). */
  message: string;
  /** What to do next, if anything. */
  detail?: string;
}

export interface ToastApi {
  push: (toast: ToastInput) => void;
}

export const ToastContext = createContext<ToastApi>({ push: () => {} });

export const useToast = () => useContext(ToastContext);
