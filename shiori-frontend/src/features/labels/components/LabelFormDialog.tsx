import { useId, useState } from "react";
import type { FormEvent } from "react";
import axios from "axios";
import { apiMessage, apiStatus } from "../../connections/apiError";
import Button from "../../../shared/ui/components/Button";
import Dialog from "../../../shared/ui/components/Dialog";
import Field, { Input } from "../../../shared/ui/components/Field";
import Notice from "../../../shared/ui/components/Notice";
import type { Label } from "../../../services/labelService";
import { nameProblem } from "../labelValidation";
import { useSaveLabel } from "../hooks/useLabels";
import TagInput from "./TagInput";

const isAiUnavailable = (err: unknown) =>
  axios.isAxiosError(err) && (err.response?.data as { code?: unknown } | undefined)?.code === "ai_unavailable";

interface Props {
  open: boolean;
  /** The label being edited, or null to create one. */
  label: Label | null;
  /** Names already taken (lower case), so a duplicate is caught before the server is asked. */
  otherNames: string[];
  onClose: () => void;
}

interface BodyProps extends Omit<Props, "open"> {
  formId: string;
  onBusy: (busy: boolean) => void;
}

const FormBody = ({ label, otherNames, onClose, formId, onBusy }: BodyProps) => {
  const [name, setName] = useState(label?.name ?? "");
  const [tags, setTags] = useState<string[]>(label?.tags ?? []);
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const save = useSaveLabel();
  const uid = useId();

  const problem = nameProblem(name, otherNames);
  const saving = save.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setTried(true);
    setFailure(null);
    if (problem) return;
    onBusy(true);
    save.mutate(
      { id: label?.id, input: { name: name.trim(), tags } },
      {
        onSuccess: () => onClose(),
        onError: (err) => {
          onBusy(false);
          const status = apiStatus(err);
          if (status === 400) return setFailure(apiMessage(err) ?? "Shiori did not accept this label.");
          if (status === 404) return setFailure("This label no longer exists. Close this window and reload the page.");
          if (status === 0) return setFailure("Could not reach Shiori. Check your connection and save again.");
          // The AI writes each label's description, so with it off nothing can be saved (the backend answers 503 ai_unavailable).
          if (status === 503 && isAiUnavailable(err)) return setFailure("The AI is not available right now, so labels cannot be saved yet.");
          setFailure("Could not save the label. Try again in a moment.");
        },
      },
    );
  };

  return (
    <form id={formId} onSubmit={submit} noValidate className="flex flex-col gap-5">
      <Field label="Label name" hint="Saved in lower case." error={tried ? problem : undefined}>
        <Input
          id={`${uid}-name`}
          value={name}
          autoComplete="off"
          data-autofocus
          readOnly={saving}
          onChange={(e) => {
            setName(e.target.value);
            setFailure(null);
          }}
        />
      </Field>
      <TagInput keyword={name} tags={tags} onChange={setTags} disabled={saving} />
      {failure && (
        <Notice tone="danger" title="Label not saved">
          {failure}
        </Notice>
      )}
    </form>
  );
};

/** Create or edit a label in the shared Dialog. The form state starts fresh each time the dialog opens. */
const LabelFormDialog = ({ open, label, otherNames, onClose }: Props) => {
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const editing = !!label;

  const close = () => {
    if (!busy) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={editing ? "Edit label" : "Create label"}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={busy}>
            {busy ? (editing ? "Saving label" : "Creating label") : editing ? "Save label" : "Create label"}
          </Button>
        </>
      }
    >
      <FormBody
        key={label?.id ?? "new"}
        formId={formId}
        label={label}
        otherNames={otherNames}
        onClose={() => {
          setBusy(false);
          onClose();
        }}
        onBusy={setBusy}
      />
    </Dialog>
  );
};

export default LabelFormDialog;
