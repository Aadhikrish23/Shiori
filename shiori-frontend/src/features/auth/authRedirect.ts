import type { Location } from "react-router-dom";

/**
 * Where to go after signing in: the page a signed-out visit was sent away from (path, query and hash, carried in
 * router state by ProtectedRoute), or the dashboard. Only paths inside this app are honoured.
 */
export const returnTarget = (state: unknown): string => {
  const from = (state as { from?: Partial<Pick<Location, "pathname" | "search" | "hash">> } | null)?.from;
  const pathname = from?.pathname;
  if (typeof pathname !== "string" || !pathname.startsWith("/") || pathname.startsWith("//")) return "/dashboard";
  return `${pathname}${typeof from?.search === "string" ? from.search : ""}${typeof from?.hash === "string" ? from.hash : ""}`;
};
