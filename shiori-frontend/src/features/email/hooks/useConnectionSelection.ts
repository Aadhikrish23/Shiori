import { useCallback, useMemo } from "react";
import type { Connection } from "../../../services/connectionService";
import { useUrlParams } from "./useUrlParams";
import { useConnections } from "../../connections/hooks/useConnections";

export const CONNECTION_PARAM = "connectionIds";

export interface ConnectionSelection {
  /** The account's mailboxes are known; nothing that depends on the selection may be asked before. */
  ready: boolean;
  /** Ids to send to the API, or undefined for "All mailboxes" (the account's own set, however it changes). */
  ids: string[] | undefined;
  /** The ids ticked in the filter (empty for "All mailboxes"). Always real mailboxes of this account, in list order. */
  selected: string[];
  /**
   * Ticks exactly these mailboxes, or what the function makes of the ones ticked when the change is applied (so two
   * changes in a row both count). Empty, or every mailbox, goes back to "All mailboxes" and clears the URL.
   */
  select: (ids: string[] | ((ticked: string[]) => string[])) => void;
}

/** The mailboxes the URL ticks: only real ones of this account, in list order; every mailbox is "All" (none ticked). */
const ticked = (raw: string | null, connections: Connection[] | undefined): string[] => {
  if (!raw || !connections) return [];
  const wanted = new Set(raw.split(",").map((id) => id.trim()));
  const chosen = connections.filter((c) => wanted.has(c.id)).map((c) => c.id);
  return chosen.length === connections.length ? [] : chosen;
};

/**
 * Which mailboxes a page shows, kept in the URL as `?connectionIds=a,b` so a reload or a shared link keeps the view.
 * Ids in the URL that are not the account's mailboxes (removed, mistyped, someone else's) are ignored and never
 * sent: the backend would answer 404 to the whole request.
 */
export const useConnectionSelection = (): ConnectionSelection => {
  const { params, change } = useUrlParams();
  const { data: connections, isPending } = useConnections();
  const raw = params.get(CONNECTION_PARAM);

  const selected = useMemo(() => ticked(raw, connections), [raw, connections]);

  const select = useCallback(
    (choice: string[] | ((ticked: string[]) => string[])) => {
      change((next) => {
        const all = connections?.length ?? 0;
        const ids = typeof choice === "function" ? choice(ticked(next.get(CONNECTION_PARAM), connections)) : choice;
        const chosen = (connections ?? []).filter((c) => ids.includes(c.id)).map((c) => c.id);
        if (chosen.length === 0 || chosen.length === all) next.delete(CONNECTION_PARAM);
        else next.set(CONNECTION_PARAM, chosen.join(","));
        next.delete("page");
      });
    },
    [connections, change],
  );

  return { ready: !isPending && !!connections, ids: selected.length > 0 ? selected : undefined, selected, select };
};
