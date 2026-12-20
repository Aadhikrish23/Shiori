import { useCallback, useMemo } from "react";
import { useUrlParams } from "./useUrlParams";
import type { EmailAction, EmailType, ListParams } from "../../../services/emailService";

/** "archived" and "important" are flags on a message, not actions: they share the Action select but are sent as flags. */
export type ActionFilter = EmailAction | "archived" | "important" | "";

export interface EmailFilters {
  label: string;
  action: ActionFilter;
  type: EmailType | "";
  page: number;
}

export const PAGE_SIZE = 20;

const ACTIONS: ActionFilter[] = ["needs_action", "waiting", "info", "noise", "archived", "important"];
const TYPES: EmailType[] = ["primary", "update", "alert", "promotion"];

/** What goes to the API: the pseudo-actions become flags. */
export const toListParams = (f: EmailFilters, connectionIds: string[] | undefined): ListParams => ({
  connectionIds,
  page: f.page,
  limit: PAGE_SIZE,
  label: f.label || undefined,
  type: f.type || undefined,
  action: f.action && f.action !== "archived" && f.action !== "important" ? f.action : undefined,
  isArchived: f.action === "archived" ? true : undefined,
  isImportant: f.action === "important" ? true : undefined,
});

/** The filters as the URL says them. Unknown values are dropped, not sent. */
const readFilters = (params: URLSearchParams): EmailFilters => {
  const action = params.get("action") as ActionFilter;
  const type = params.get("type") as EmailType;
  const page = Number.parseInt(params.get("page") ?? "", 10);
  return {
    label: params.get("label") ?? "",
    action: ACTIONS.includes(action) ? action : "",
    type: TYPES.includes(type) ? type : "",
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
};

/** The message filters, kept in the URL next to `connectionIds`. */
export const useEmailFilters = () => {
  const { params, change } = useUrlParams();
  const filters = useMemo(() => readFilters(params), [params]);

  /**
   * Changes filters; any change but the page itself goes back to page 1. The new URL is built from the URL as it is
   * when this change is applied (useUrlParams), never from the filters of the render that made the call: two changes
   * in a row, before React has rendered in between, both stay.
   */
  const update = useCallback(
    (patch: Partial<EmailFilters>) => {
      change((next) => {
        const merged = { ...readFilters(next), ...patch, page: patch.page ?? 1 };
        for (const key of ["label", "action", "type"] as const) {
          if (merged[key]) next.set(key, merged[key]);
          else next.delete(key);
        }
        if (merged.page > 1) next.set("page", String(merged.page));
        else next.delete("page");
      });
    },
    [change],
  );

  const clear = useCallback(() => update({ label: "", action: "", type: "" }), [update]);
  const active = !!(filters.label || filters.action || filters.type);

  return { filters, update, clear, active };
};
