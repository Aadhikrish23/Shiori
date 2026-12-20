import { useQuery } from "@tanstack/react-query";
import { getSingleEmail } from "../../../services/emailService";
import { useAuthStore } from "../../../store/authStore";
import { messageKeys } from "../queryKeys";

/** The full body of one message, from its own mailbox (GET /email/:connectionId/:id). */
export const useEmailDetail = (connectionId: string | undefined, id: string | undefined) => {
  const accountId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: messageKeys.detail(accountId, connectionId ?? "", id ?? ""),
    queryFn: () => getSingleEmail(connectionId!, id!),
    enabled: !!accountId && !!connectionId && !!id,
    staleTime: 60_000,
    retry: false,
  });
};
