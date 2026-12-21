import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useMemo } from "react";
import {
  listConnections,
  reconnectConnection,
  removeConnection,
  startConnect,
} from "../../../services/connectionService";
import type { Connection } from "../../../services/connectionService";
import { PluginContext } from "../../../plugin/PluginContext";
import { useAuthStore } from "../../../store/authStore";
import { connectionColorIndexes } from "../../../shared/ui/connectionPalette";

/** Query keys carry the account id, so a second account on the same browser can never be served the first one's data. */
export const connectionKeys = {
  list: (accountId: string | undefined) => ["connections", accountId] as const,
  schedule: (accountId: string | undefined, connectionId: string) => ["schedule", accountId, connectionId] as const,
};

const useAccountId = () => useAuthStore((s) => s.user?.id);

export const useConnections = () => {
  const accountId = useAccountId();
  return useQuery({
    queryKey: connectionKeys.list(accountId),
    queryFn: listConnections,
    enabled: !!accountId,
  });
};

/**
 * Palette slot of every mailbox by its position in the account's list (the backend lists them oldest first),
 * so up to eight mailboxes always get different colours. Pass the result to `ConnectionChip colorIndex`.
 */
export const useConnectionColors = (): Record<string, number> => {
  const { data } = useConnections();
  return useMemo(() => connectionColorIndexes((data ?? []).map((c) => c.id)), [data]);
};

/** Asks for the Google consent URL of a mailbox: the backend's own route standalone, the session-less link route inside Hina. */
export const useReconnect = () => {
  const link = useContext(PluginContext).connect === "link";
  return useMutation({ mutationFn: (id: string) => (link ? startConnect(id) : reconnectConnection(id)) });
};

export const useRemoveConnection = () => {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  return useMutation({
    mutationFn: (id: string) => removeConnection(id),
    onSuccess: (_data, id) => {
      // A late answer for an account that has since signed out must not touch the next account's cache.
      if (useAuthStore.getState().user?.id !== accountId) return;
      // The list is exact after a 204, so drop the row now; the refetch then confirms it.
      queryClient.setQueryData<Connection[]>(connectionKeys.list(accountId), (old) => old?.filter((c) => c.id !== id));
      queryClient.removeQueries({ queryKey: connectionKeys.schedule(accountId, id) });
      void queryClient.invalidateQueries({ queryKey: connectionKeys.list(accountId) });
    },
  });
};
