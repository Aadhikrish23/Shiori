import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useMemo } from "react";
import {
  getGoogleSetup,
  listConnections,
  reconnectConnection,
  removeConnection,
  startConnect,
} from "../../../services/connectionService";
import type { Connection } from "../../../services/connectionService";
import { messageKeys } from "../../email/queryKeys";
import { PluginContext } from "../../../plugin/PluginContext";
import { useAuthStore } from "../../../store/authStore";
import { connectionColorIndexes } from "../../../shared/ui/connectionPalette";

/** Query keys carry the account id, so a second account on the same browser can never be served the first one's data. */
export const connectionKeys = {
  list: (accountId: string | undefined) => ["connections", accountId] as const,
  schedule: (accountId: string | undefined, connectionId: string) => ["schedule", accountId, connectionId] as const,
};

const useAccountId = () => useAuthStore((s) => s.user?.id);

/** How often a hosted page re-reads the list while a mailbox says it is running (see useConnections). */
export const RUNNING_REFRESH_MS = 5000;

export const useConnections = () => {
  const accountId = useAccountId();
  // Inside Hina there is no socket to say a run ended, and a scheduled (cron) run never appears in job-status. So while the list
  // itself says a mailbox is running, it is read again every few seconds, and the reads stop by themselves once nothing runs.
  // Standalone (session mode) keeps no interval: the socket's job-complete refreshes it.
  const hostedWithoutSocket = useContext(PluginContext).mode === "token";
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: connectionKeys.list(accountId),
    queryFn: async () => {
      const next = await listConnections();
      // A mailbox that was running and no longer is: a run ended (a scheduled one shows nowhere else), so what it processed
      // is new. Done here, where every page that reads the list passes, not in one page's hook.
      if (hostedWithoutSocket) {
        const before = queryClient.getQueryData<Connection[]>(connectionKeys.list(accountId));
        if (before?.some((c) => c.isRunning && !next.some((n) => n.id === c.id && n.isRunning))) {
          void queryClient.invalidateQueries({ queryKey: messageKeys.all(accountId) });
        }
      }
      return next;
    },
    enabled: !!accountId,
    refetchInterval: hostedWithoutSocket ? (query) => (query.state.data?.some((c) => c.isRunning) ? RUNNING_REFRESH_MS : false) : false,
  });
};

/** The Google app's state, asked only inside Hina. Undefined while unknown: the screen then behaves as if it were set up. */
export const useGoogleSetup = () => {
  const accountId = useAccountId();
  const hosted = useContext(PluginContext).connect === "link";
  return useQuery({ queryKey: ["google-setup", accountId], queryFn: getGoogleSetup, enabled: hosted && !!accountId }).data;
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
