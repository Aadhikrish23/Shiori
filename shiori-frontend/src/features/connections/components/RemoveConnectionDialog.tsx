import Button from "../../../shared/ui/components/Button";
import Dialog from "../../../shared/ui/components/Dialog";
import Notice from "../../../shared/ui/components/Notice";
import type { Connection } from "../../../services/connectionService";

interface Props {
  connection: Connection | null;
  busy: boolean;
  /** What went wrong with the last attempt; the dialog stays open while it is set. */
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Asks before a mailbox is removed, and says exactly what that deletes. Focus starts on Cancel. */
const RemoveConnectionDialog = ({ connection, busy, error, onCancel, onConfirm }: Props) => (
  <Dialog
    open={!!connection}
    onClose={() => {
      if (!busy) onCancel();
    }}
    title={connection ? `Remove ${connection.address}?` : "Remove mailbox?"}
    description={
      connection
        ? `Shiori deletes the stored emails and results for ${connection.address} and asks Google to revoke its access. Your labels stay. Nothing is deleted in Gmail itself. This cannot be undone.`
        : undefined
    }
    footer={
      <>
        <Button variant="secondary" onClick={onCancel} disabled={busy} data-autofocus>
          Cancel
        </Button>
        <Button variant="danger" onClick={onConfirm} loading={busy}>
          {busy ? "Removing mailbox" : "Remove mailbox"}
        </Button>
      </>
    }
  >
    {error && (
      <Notice tone="danger" title="Removal not confirmed">
        {error}
      </Notice>
    )}
  </Dialog>
);

export default RemoveConnectionDialog;
