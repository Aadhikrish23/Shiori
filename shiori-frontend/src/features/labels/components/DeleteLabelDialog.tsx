import { useState } from "react";
import { apiStatus } from "../../connections/apiError";
import Button from "../../../shared/ui/components/Button";
import Dialog from "../../../shared/ui/components/Dialog";
import Notice from "../../../shared/ui/components/Notice";
import type { Label } from "../../../services/labelService";
import { useDeleteLabel } from "../hooks/useLabels";

interface Props {
  label: Label | null;
  onClose: () => void;
}

/** Asks before deleting a label, because every mailbox stops sorting into it. */
const DeleteLabelDialog = ({ label, onClose }: Props) => {
  const remove = useDeleteLabel();
  const [failure, setFailure] = useState<string | null>(null);

  const close = () => {
    if (remove.isPending) return;
    setFailure(null);
    remove.reset();
    onClose();
  };

  const confirm = () => {
    if (!label || remove.isPending) return;
    setFailure(null);
    remove.mutate(label.id, {
      onSuccess: () => onClose(),
      onError: (err) => {
        // Already gone somewhere else: the list refreshes without it, which is what was asked for.
        if (apiStatus(err) === 404) return onClose();
        setFailure(apiStatus(err) === 0 ? "Could not reach Shiori. Check your connection and try again." : "Could not delete the label. Try again in a moment.");
      },
    });
  };

  return (
    <Dialog
      open={!!label}
      onClose={close}
      title={label ? `Delete the label ${label.name}?` : "Delete label"}
      footer={
        <>
          <Button variant="ghost" data-autofocus onClick={close}>
            Cancel
          </Button>
          <Button variant="danger" loading={remove.isPending} onClick={confirm}>
            {remove.isPending ? "Deleting label" : "Delete label"}
          </Button>
        </>
      }
    >
      <p className="text-base text-muted">
        Shiori stops sorting new messages into this label in every mailbox. Messages already sorted keep their category. This cannot be undone.
      </p>
      {failure && (
        <Notice tone="danger" title="Label not deleted" className="mt-4">
          {failure}
        </Notice>
      )}
    </Dialog>
  );
};

export default DeleteLabelDialog;
