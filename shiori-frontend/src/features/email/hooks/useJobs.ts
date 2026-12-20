import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { getJobStatus } from "../../../services/emailService";
import { useAuthStore } from "../../../store/authStore";
import { isLive, useEmailStore } from "../../../store/emailStore";
import { jobKeys } from "../queryKeys";

/** While a run is live and the socket might have dropped an event, ask the server this often. */
const LIVE_POLL_MS = 5000;

/**
 * Keeps the job store in step with GET /email/job-status: once when the page opens (so a reload shows the runs that
 * are still going), again when the socket reconnects (see services/socket.ts), and every few seconds while a run is
 * live. The socket events keep it current in between.
 */
export const useJobStatusSync = () => {
  const accountId = useAuthStore((s) => s.user?.id);
  const syncJobs = useEmailStore((s) => s.syncJobs);
  const anyLive = useEmailStore((s) => Object.values(s.jobs).some(isLive));

  const query = useQuery({
    queryKey: jobKeys.status(accountId),
    queryFn: getJobStatus,
    enabled: !!accountId,
    refetchInterval: anyLive ? LIVE_POLL_MS : false,
    retry: false,
  });

  useEffect(() => {
    if (query.data) syncJobs(query.data);
  }, [query.data, syncJobs]);

  return query;
};
