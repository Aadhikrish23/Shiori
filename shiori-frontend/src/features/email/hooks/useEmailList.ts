import { useQuery } from "@tanstack/react-query";
import { getEmailList, getStats } from "../../../services/emailService";
import type { ListParams } from "../../../services/emailService";
import { useAuthStore } from "../../../store/authStore";
import { messageKeys } from "../queryKeys";

/**
 * One page of the merged list over the chosen mailboxes (`params.connectionIds`; none means all). `enabled` waits for
 * the mailbox list, so a made-up id from the URL is never sent. The key carries the account id.
 */
export const useEmailList = (params: ListParams, enabled: boolean) => {
  const accountId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: messageKeys.list(accountId, params),
    queryFn: () => getEmailList(params),
    enabled: !!accountId && enabled,
    retry: false, // the page offers "Load messages again"
  });
};

/** Totals over the chosen mailboxes. */
export const useEmailStats = (connectionIds: string[] | undefined, enabled: boolean) => {
  const accountId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: messageKeys.stats(accountId, connectionIds),
    queryFn: () => getStats(connectionIds),
    enabled: !!accountId && enabled,
    retry: false,
  });
};
