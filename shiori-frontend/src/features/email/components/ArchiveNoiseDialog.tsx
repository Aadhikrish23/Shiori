import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { archiveall } from "../../../services/emailService";
import type { Connection } from "../../../services/connectionService";
import { useAuthStore } from "../../../store/authStore";
import Button from "../../../shared/ui/components/Button";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import Dialog from "../../../shared/ui/components/Dialog";
import Notice from "../../../shared/ui/components/Notice";
import { apiStatus } from "../../connections/apiError";
import { messageKeys } from "../queryKeys";

interface Props {
  open: boolean;
  /** The mailboxes the filter shows; empty means all of them. */
  scope: Connection[];
  colors: Record<string, number>;
  onClose: () => void;
  /** The result, for the page to report once this window is closed. */
  onDone: (result: { archived: number; skipped: number }) => void;
}

/** Asks before archiving every message sorted as noise: it names which mailboxes, and what is left alone. */
const ArchiveNoiseDialog = ({ open, scope, colors, onClose, onDone }: Props) => {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((s) => s.user?.id);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const close = () => {
    if (busy) return;
    setFailure(null);
    onClose();
  };

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await archiveall(scope.length > 0 ? scope.map((c) => c.id) : undefined);
      if (useAuthStore.getState().user?.id === accountId) void queryClient.invalidateQueries({ queryKey: messageKeys.all(accountId) });
      onDone(result);
      onClose();
    } catch (err) {
      setFailure(apiStatus(err) === 0 ? "Could not reach Shiori. Check your connection and try again." : "Could not archive the noise. Nothing may have changed; check the list and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={scope.length > 0 ? "Archive noise in these mailboxes?" : "Archive noise in all mailboxes?"}
      footer={
        <>
          <Button variant="ghost" data-autofocus onClick={close}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => void confirm()}>
            {busy ? "Archiving" : "Archive noise"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-base text-muted">
        <p>
          Shiori archives every message it sorted as noise
          {scope.length > 0 ? " in:" : ", in every mailbox that is connected."}
        </p>
        {scope.length > 0 && (
          <ul className="flex flex-wrap gap-1.5">
            {scope.map((c) => (
              <li key={c.id}>
                <ConnectionChip connection={{ id: c.id, address: c.address, provider: c.provider, status: c.status }} colorIndex={colors[c.id] ?? 0} />
              </li>
            ))}
          </ul>
        )}
        <p>Mailboxes that need a reconnect are skipped. You can unarchive any message afterwards.</p>
        {failure && (
          <Notice tone="danger" title="Noise not archived">
            {failure}
          </Notice>
        )}
      </div>
    </Dialog>
  );
};

export default ArchiveNoiseDialog;
