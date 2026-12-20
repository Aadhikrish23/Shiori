import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getSchedule, saveSchedule } from "../../../services/scheduleService";
import type { ScheduleUpdate } from "../../../services/scheduleService";
import type { ScheduleView } from "../../../services/connectionService";
import { useAuthStore } from "../../../store/authStore";
import { connectionKeys } from "./useConnections";

export const useConnectionSchedule = (connectionId: string) => {
  const accountId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: connectionKeys.schedule(accountId, connectionId),
    queryFn: () => getSchedule(connectionId),
    enabled: !!accountId,
  });
};

/** Saves one connection's schedule. Nothing is shown as saved until the server has said so. */
export const useSaveSchedule = (connectionId: string) => {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((s) => s.user?.id);
  return useMutation({
    mutationFn: (update: ScheduleUpdate) => saveSchedule(connectionId, update),
    onSuccess: (_data, update) => {
      // A late answer for an account that has since signed out must not touch the next account's cache.
      if (useAuthStore.getState().user?.id !== accountId) return;
      queryClient.setQueryData<ScheduleView>(connectionKeys.schedule(accountId, connectionId), (old) =>
        old ? { ...old, ...update } : old,
      );
      void queryClient.invalidateQueries({ queryKey: connectionKeys.list(accountId) });
    },
  });
};
