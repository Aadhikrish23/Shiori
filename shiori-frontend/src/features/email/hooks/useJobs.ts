import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect } from "react";
import { PluginContext } from "../../../plugin/PluginContext";
import { getJobStatus } from "../../../services/emailService";
import { useAuthStore } from "../../../store/authStore";
import { isLive, useEmailStore } from "../../../store/emailStore";
import { connectionKeys, useConnections } from "../../connections/hooks/useConnections";
import { jobKeys, messageKeys } from "../queryKeys";

/** While a run is live and the socket might have dropped an event, ask the server this often. Without a socket (inside Hina) this is the only way to follow a run. */
const LIVE_POLL_MS = 5000;

/**
 * Keeps the job store in step with GET /email/job-status: once when the page opens (so a reload shows the runs that
 * are still going), again when the socket reconnects (see services/socket.ts), and every few seconds while a run is
 * live. The socket events keep it current in between.
 *
 * Inside Hina ("token" mode) there is no socket: the page asks every few seconds whenever a run this page started is live
 * or any mailbox says it is running (a scheduled run this page never saw start), takes the stage and counts from the answer,
 * and, when a run it was following has ended, asks once for the mailboxes and the messages again (what job-complete does
 * standalone). Nothing is asked when nothing is running.
 */
export const useJobStatusSync = () => {
  const accountId = useAuthStore((s) => s.user?.id);
  const hostedWithoutSocket = useContext(PluginContext).mode === "token";
  const queryClient = useQueryClient();
  const syncJobs = useEmailStore((s) => s.syncJobs);
  const anyLive = useEmailStore((s) => Object.values(s.jobs).some(isLive));
  const connections = useConnections();
  const anyRunning = hostedWithoutSocket && (connections.data?.some((c) => c.isRunning) ?? false);

  const query = useQuery({
    queryKey: jobKeys.status(accountId),
    queryFn: getJobStatus,
    enabled: !!accountId,
    refetchInterval: anyLive || anyRunning ? LIVE_POLL_MS : false,
    retry: false,
  });

  useEffect(() => {
    if (!query.data) return;
    const before = useEmailStore.getState().jobs;
    syncJobs(query.data);
    if (!hostedWithoutSocket) return;
    const after = useEmailStore.getState().jobs;
    const stillRunning = new Set(query.data.filter((j) => ["waiting", "active", "delayed", "prioritized", "waiting-children"].includes(j.status)).map((j) => j.connectionId));
    // A run this page was following that is no longer live, or a mailbox the list still calls running that has no live run.
    const ended =
      Object.keys(before).some((id) => isLive(before[id]) && !isLive(after[id])) ||
      (connections.data ?? []).some((c) => c.isRunning && !stillRunning.has(c.id));
    if (!ended) return;
    void queryClient.invalidateQueries({ queryKey: messageKeys.all(accountId) });
    void queryClient.invalidateQueries({ queryKey: connectionKeys.list(accountId) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per answer; the mailbox list is read as it is at that moment
  }, [query.data, syncJobs]);

  return query;
};
