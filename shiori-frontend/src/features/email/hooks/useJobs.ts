import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useRef } from "react";
import { PluginContext } from "../../../plugin/PluginContext";
import { getJobStatus } from "../../../services/emailService";
import { useAuthStore } from "../../../store/authStore";
import { isLive, useEmailStore } from "../../../store/emailStore";
import { connectionKeys, useConnections } from "../../connections/hooks/useConnections";
import { jobKeys, messageKeys } from "../queryKeys";

/** While a run is live and the socket might have dropped an event, ask the server this often. Without a socket (inside Hina) this is the only way to follow a run. */
const LIVE_POLL_MS = 5000;
/** Inside Hina, after failed answers the wait grows 5 s, 10 s, 20 s, 30 s (and stays there) until an answer comes. */
const BACKOFF_MS = [LIVE_POLL_MS, 10_000, 20_000, 30_000];

/**
 * Keeps the job store in step with GET /email/job-status: once when the page opens (so a reload shows the runs that
 * are still going), again when the socket reconnects (see services/socket.ts), and every few seconds while a run is
 * live. The socket events keep it current in between.
 *
 * Inside Hina ("token" mode) there is no socket: the page asks every few seconds whenever a run this page started is live
 * or any mailbox says it is running (a scheduled run this page never saw start), takes the stage and counts from the answer,
 * and, when a run it was following has ended, asks once for the mailboxes and the messages again (what job-complete does
 * standalone). The mailbox list refreshes itself while any mailbox is running (useConnections), so a scheduled run's end shows
 * there (and the messages are asked for again then), and polling stops once nothing is running. Nothing is asked when nothing
 * is running. A failing job-status backs off instead of hammering the server.
 */
export const useJobStatusSync = () => {
  const accountId = useAuthStore((s) => s.user?.id);
  const hostedWithoutSocket = useContext(PluginContext).mode === "token";
  const queryClient = useQueryClient();
  const syncJobs = useEmailStore((s) => s.syncJobs);
  const anyLive = useEmailStore((s) => Object.values(s.jobs).some(isLive));
  const connections = useConnections();
  const anyRunning = hostedWithoutSocket && (connections.data?.some((c) => c.isRunning) ?? false);
  const failures = useRef(0);

  const query = useQuery({
    queryKey: jobKeys.status(accountId),
    queryFn: async () => {
      try {
        const jobs = await getJobStatus();
        failures.current = 0;
        return jobs;
      } catch (err) {
        failures.current += 1;
        throw err;
      }
    },
    enabled: !!accountId,
    refetchInterval: () => {
      if (!anyLive && !anyRunning) return false;
      return hostedWithoutSocket ? BACKOFF_MS[Math.min(failures.current, BACKOFF_MS.length - 1)] : LIVE_POLL_MS;
    },
    retry: false,
  });

  useEffect(() => {
    if (!query.data) return;
    const before = useEmailStore.getState().jobs;
    syncJobs(query.data);
    if (!hostedWithoutSocket) return;
    const after = useEmailStore.getState().jobs;
    // A run this page was following that is no longer live.
    if (!Object.keys(before).some((id) => isLive(before[id]) && !isLive(after[id]))) return;
    void queryClient.invalidateQueries({ queryKey: messageKeys.all(accountId) });
    void queryClient.invalidateQueries({ queryKey: connectionKeys.list(accountId) });
  }, [query.data, syncJobs, hostedWithoutSocket, queryClient, accountId]);

  // A scheduled run ends without job-status ever showing it: the refreshed mailbox list is where it shows, and new messages came with it.
  const running = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!hostedWithoutSocket || !connections.data) return;
    const now = new Set(connections.data.filter((c) => c.isRunning).map((c) => c.id));
    const ended = running.current !== null && [...running.current].some((id) => !now.has(id));
    running.current = now;
    if (ended) void queryClient.invalidateQueries({ queryKey: messageKeys.all(accountId) });
  }, [connections.data, hostedWithoutSocket, queryClient, accountId]);

  return query;
};
