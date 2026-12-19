import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createLabel, deleteLabel, getLabels, setLabelOptOut, updateLabel } from "../../../services/labelService";
import type { Label, LabelInput } from "../../../services/labelService";
import { getTagSuggestions } from "../../../services/tagService";
import { useAuthStore } from "../../../store/authStore";

/** Query keys carry the account id, so a second account on the same browser can never be served the first one's labels. */
export const labelKeys = {
  list: (accountId: string | undefined) => ["labels", accountId] as const,
  tags: (accountId: string | undefined, keyword: string) => ["tags", accountId, keyword] as const,
};

const useAccountId = () => useAuthStore((s) => s.user?.id);

export const useLabels = () => {
  const accountId = useAccountId();
  return useQuery({ queryKey: labelKeys.list(accountId), queryFn: getLabels, enabled: !!accountId });
};

/** Creates (no `id`) or updates (with `id`) a label, then reloads the list: the answer lacks the per-mailbox switches. */
export const useSaveLabel = () => {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: LabelInput }): Promise<Label> =>
      id ? updateLabel(id, input) : createLabel(input),
    onSuccess: () => {
      if (useAuthStore.getState().user?.id !== accountId) return;
      return queryClient.invalidateQueries({ queryKey: labelKeys.list(accountId) });
    },
  });
};

export const useDeleteLabel = () => {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  return useMutation({
    mutationFn: (id: string) => deleteLabel(id),
    onSuccess: (_data, id) => {
      if (useAuthStore.getState().user?.id !== accountId) return;
      queryClient.setQueryData<Label[]>(labelKeys.list(accountId), (old) => old?.filter((l) => l.id !== id));
      void queryClient.invalidateQueries({ queryKey: labelKeys.list(accountId) });
    },
  });
};

/** The same list with one switch flipped. */
export const withOptOut = (labels: Label[] | undefined, labelId: string, connectionId: string, optedOut: boolean) =>
  labels?.map((l) => {
    if (l.id !== labelId) return l;
    const others = (l.optedOutConnectionIds ?? []).filter((id) => id !== connectionId);
    return { ...l, optedOutConnectionIds: optedOut ? [...others, connectionId] : others };
  });

/**
 * Switches a label on or off for one mailbox. The switch moves at once and moves back if the server refuses
 * (the caller shows the failure); the list is reloaded afterwards, so the server's answer is what stays.
 */
export const useSetLabelOptOut = () => {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  const key = labelKeys.list(accountId);
  return useMutation({
    mutationKey: ["label-opt-out"],
    mutationFn: (v: { labelId: string; connectionId: string; optedOut: boolean }) =>
      setLabelOptOut(v.labelId, v.connectionId, v.optedOut),
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<Label[]>(key, (old) => withOptOut(old, v.labelId, v.connectionId, v.optedOut));
    },
    onError: (_err, v) => {
      if (useAuthStore.getState().user?.id !== accountId) return;
      queryClient.setQueryData<Label[]>(key, (old) => withOptOut(old, v.labelId, v.connectionId, !v.optedOut));
    },
    onSettled: () => {
      if (useAuthStore.getState().user?.id !== accountId) return;
      // While another switch is still in flight its answer will reload the list; reloading now would undo it.
      if (queryClient.isMutating({ mutationKey: ["label-opt-out"] }) <= 1) void queryClient.invalidateQueries({ queryKey: key });
    },
  });
};

const useDebounced = (value: string, ms: number) => {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return debounced;
};

/** Tags other people used with this label name. Waits for a pause in typing; a failure just means no suggestions. */
export const useTagSuggestions = (name: string) => {
  const accountId = useAccountId();
  const keyword = useDebounced(name.trim().toLowerCase(), 300);
  const { data } = useQuery({
    queryKey: labelKeys.tags(accountId, keyword),
    queryFn: () => getTagSuggestions(keyword),
    enabled: !!accountId && !!keyword,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return keyword ? (data ?? []) : [];
};
