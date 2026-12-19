import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { archiveEmail, markImportant, unarchiveEmail, unmarkImportant } from "../../../services/emailService";
import type { EmailListItem, EmailPage } from "../../../services/emailService";
import { useAuthStore } from "../../../store/authStore";
import { apiStatus } from "../../connections/apiError";
import { messageKeys } from "../queryKeys";

export type MessageAction = "star" | "unstar" | "archive" | "unarchive";

const calls: Record<MessageAction, (connectionId: string, id: string) => Promise<void>> = {
  star: markImportant,
  unstar: unmarkImportant,
  archive: archiveEmail,
  unarchive: unarchiveEmail,
};

/** What the backend records for each action (Backend emailController + messageService): archiving also removes the star. */
const changes: Record<MessageAction, Partial<EmailListItem>> = {
  star: { isImportant: true, action: "needs_action" },
  unstar: { isImportant: false, action: "info" },
  archive: { isArchived: true, isImportant: false, action: "noise" },
  unarchive: { isArchived: false, action: "info" },
};

export interface ActionFailure {
  /** reconnect: HTTP 409, the mailbox's Google grant is gone. gone: 404. other: anything else, nothing changed. */
  kind: "reconnect" | "gone" | "other";
  action: MessageAction;
  subject: string;
  address: string;
}

export type ActionResult = { ok: true; item: EmailListItem } | { ok: false; failure: ActionFailure };

export const messageKey = (item: Pick<EmailListItem, "connectionId" | "externalId">) => `${item.connectionId}/${item.externalId}`;

/**
 * Star, unstar, archive and unarchive one message in its own mailbox. Nothing moves until the server agrees: on
 * success the row is updated in every cached list (and the open message, through the returned item); on failure the
 * row stays exactly as it was and the failure says why.
 */
export const useMessageActions = () => {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((s) => s.user?.id);
  const inFlight = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const perform = useCallback(
    async (item: EmailListItem, action: MessageAction): Promise<ActionResult | null> => {
      const key = messageKey(item);
      if (inFlight.current.has(key)) return null; // a second press while the first is in flight sends nothing
      inFlight.current.add(key);
      setBusy(new Set(inFlight.current));
      try {
        await calls[action](item.connectionId, item.externalId);
        const updated = { ...item, ...changes[action] };
        // The answer of a request that outlived its account must not touch the next account's cache.
        if (useAuthStore.getState().user?.id === accountId) {
          queryClient.setQueriesData<EmailPage>({ queryKey: [...messageKeys.all(accountId), "list"] }, (old) =>
            old && { ...old, data: old.data.map((m) => (messageKey(m) === key ? { ...m, ...changes[action] } : m)) },
          );
          // Filtered lists and totals are now out of date; they are reloaded the next time they are shown.
          void queryClient.invalidateQueries({ queryKey: messageKeys.all(accountId), refetchType: "none" });
        }
        return { ok: true, item: updated };
      } catch (err) {
        const status = apiStatus(err);
        const kind = status === 409 ? "reconnect" : status === 404 ? "gone" : "other";
        return { ok: false, failure: { kind, action, subject: item.subject, address: item.connection.address } };
      } finally {
        inFlight.current.delete(key);
        setBusy(new Set(inFlight.current));
      }
    },
    [accountId, queryClient],
  );

  return { perform, isBusy: (item: EmailListItem) => busy.has(messageKey(item)) };
};
