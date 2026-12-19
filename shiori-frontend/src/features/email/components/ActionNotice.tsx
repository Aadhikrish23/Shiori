import Button from "../../../shared/ui/components/Button";
import LinkButton from "../../../shared/ui/components/LinkButton";
import Notice from "../../../shared/ui/components/Notice";
import type { ActionFailure, MessageAction } from "../hooks/useMessageActions";

const VERB: Record<MessageAction, string> = {
  star: "star",
  unstar: "unstar",
  archive: "archive",
  unarchive: "unarchive",
};

interface Props {
  failure: ActionFailure;
  onDismiss?: () => void;
  className?: string;
}

/**
 * Says why a row action did not happen, in plain words, and what to do. In every case the message was left as it was.
 * The 409 case (the mailbox's Google sign-in is gone) offers the way to Settings.
 */
const ActionNotice = ({ failure, onDismiss, className }: Props) => {
  const dismiss = onDismiss && (
    <Button size="sm" variant="ghost" className="-ml-3 sm:ml-0" onClick={onDismiss}>
      Dismiss
    </Button>
  );

  if (failure.kind === "reconnect") {
    return (
      <Notice
        tone="warn"
        urgent
        className={className}
        title={`${failure.address} needs to be reconnected`}
        action={
          <div className="flex flex-wrap justify-end gap-1">
            <LinkButton to="/settings" size="sm" variant="secondary">
              Reconnect in Settings
            </LinkButton>
            {dismiss}
          </div>
        }
      >
        Gmail rejected the saved sign-in. This message was not changed.
      </Notice>
    );
  }
  if (failure.kind === "gone") {
    return (
      <Notice tone="warn" className={className} title={`“${failure.subject}” is no longer in ${failure.address}`} action={dismiss}>
        It may have been deleted there. Nothing was changed here.
      </Notice>
    );
  }
  return (
    <Notice tone="danger" className={className} title={`Could not ${VERB[failure.action]} “${failure.subject}”`} action={dismiss}>
      Nothing was changed. Try again in a moment.
    </Notice>
  );
};

export default ActionNotice;
