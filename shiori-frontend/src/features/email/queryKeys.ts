import type { ListParams } from "../../services/emailService";

/** Query keys carry the account id, so a second account on the same browser can never be served the first one's mail. */
export const messageKeys = {
  /** Everything about messages of one account: lists, totals, details. Invalidate this when a run completes. */
  all: (accountId: string | undefined) => ["messages", accountId] as const,
  list: (accountId: string | undefined, params: ListParams) => ["messages", accountId, "list", params] as const,
  stats: (accountId: string | undefined, ids: string[] | undefined) => ["messages", accountId, "stats", ids ?? "all"] as const,
  dashboard: (accountId: string | undefined, ids: string[] | undefined) => ["messages", accountId, "dashboard", ids ?? "all"] as const,
  overview: (accountId: string | undefined, ids: string[] | undefined) => ["messages", accountId, "overview", ids ?? "all"] as const,
  detail: (accountId: string | undefined, connectionId: string, id: string) => ["messages", accountId, "detail", connectionId, id] as const,
};

export const jobKeys = {
  status: (accountId: string | undefined) => ["jobs", accountId] as const,
};
