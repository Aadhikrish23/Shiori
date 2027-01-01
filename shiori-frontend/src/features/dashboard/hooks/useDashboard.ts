import { useQuery } from "@tanstack/react-query";
import { getDashboard, getOverview } from "../../../services/emailService";
import { useAuthStore } from "../../../store/authStore";
import { messageKeys } from "../../email/queryKeys";

/** Totals and label counts, merged over the chosen mailboxes (none chosen means all). */
export const useDashboard = (connectionIds: string[] | undefined, enabled: boolean) => {
  const accountId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: messageKeys.dashboard(accountId, connectionIds),
    queryFn: () => getDashboard(connectionIds),
    enabled: !!accountId && enabled,
    retry: false,
  });
};

/** What is still unprocessed in Gmail. It asks Gmail, so it can be slow; a mailbox that needs a reconnect is `skipped`. */
export const useOverview = (connectionIds: string[] | undefined, enabled: boolean) => {
  const accountId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: messageKeys.overview(accountId, connectionIds),
    queryFn: () => getOverview(connectionIds),
    enabled: !!accountId && enabled,
    retry: false,
    staleTime: 30_000,
  });
};
