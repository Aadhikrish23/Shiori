import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useConnections } from "../../connections/hooks/useConnections";

export const CONNECTION_PARAM = "connectionIds";

export interface ConnectionSelection {
  /** The account's mailboxes are known; nothing that depends on the selection may be asked before. */
  ready: boolean;
  /** Ids to send to the API, or undefined for "All mailboxes" (the account's own set, however it changes). */
  ids: string[] | undefined;
  /** The ids ticked in the filter (empty for "All mailboxes"). Always real mailboxes of this account, in list order. */
  selected: string[];
  /** Ticks exactly these mailboxes. Empty, or every mailbox, goes back to "All mailboxes" and clears the URL. */
  select: (ids: string[]) => void;
}

/**
 * Which mailboxes a page shows, kept in the URL as `?connectionIds=a,b` so a reload or a shared link keeps the view.
 * Ids in the URL that are not the account's mailboxes (removed, mistyped, someone else's) are ignored and never
 * sent: the backend would answer 404 to the whole request.
 */
export const useConnectionSelection = (): ConnectionSelection => {
  const [params, setParams] = useSearchParams();
  const { data: connections, isPending } = useConnections();
  const raw = params.get(CONNECTION_PARAM);

  const selected = useMemo(() => {
    if (!raw || !connections) return [];
    const wanted = new Set(raw.split(",").map((id) => id.trim()));
    const chosen = connections.filter((c) => wanted.has(c.id)).map((c) => c.id);
    return chosen.length === connections.length ? [] : chosen;
  }, [raw, connections]);

  const select = useCallback(
    (ids: string[]) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const all = connections?.length ?? 0;
          const chosen = (connections ?? []).filter((c) => ids.includes(c.id)).map((c) => c.id);
          if (chosen.length === 0 || chosen.length === all) next.delete(CONNECTION_PARAM);
          else next.set(CONNECTION_PARAM, chosen.join(","));
          next.delete("page");
          return next;
        },
        { replace: false },
      );
    },
    [connections, setParams],
  );

  return { ready: !isPending && !!connections, ids: selected.length > 0 ? selected : undefined, selected, select };
};
