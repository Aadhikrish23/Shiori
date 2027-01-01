import { Archive, ArchiveRestore, Star } from "lucide-react";
import { memo } from "react";
import { absoluteTime, relativeTime } from "../../connections/format";
import Badge from "../../../shared/ui/components/Badge";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import IconButton from "../../../shared/ui/components/IconButton";
import type { EmailAction, EmailListItem } from "../../../services/emailService";
import type { MessageAction } from "../hooks/useMessageActions";

const ACTION_LABEL: Record<EmailAction, string> = {
  needs_action: "Needs action",
  waiting: "Waiting",
  info: "Info",
  noise: "Noise",
};

interface Props {
  email: EmailListItem;
  /** Palette slot of the mailbox this message came from. */
  colorIndex: number;
  busy: boolean;
  onOpen: (email: EmailListItem) => void;
  onAction: (email: EmailListItem, action: MessageAction) => void;
}

/**
 * One message. The subject is the only control that opens it (and stretches over the row, so the whole row is a
 * target for a pointer while keyboards get a single stop); star and archive sit on top of that, each named for its
 * message. The chip says which mailbox it came from.
 */
const EmailRow = ({ email, colorIndex, busy, onOpen, onAction }: Props) => {
  const subject = email.subject || "(No subject)";
  return (
    <li className="relative flex items-start gap-2 px-4 py-3 transition-colors duration-[120ms] ease-out-soft hover:bg-[color-mix(in_srgb,var(--text)_4%,transparent)]">
      <div className="min-w-0 flex-1 lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center lg:gap-x-6">
        <div className="min-w-0">
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => onOpen(email)}
          className="-my-[11px] block max-w-full truncate py-[11px] text-left text-base font-semibold text-ink md:my-0 md:py-0 after:absolute after:inset-0 after:content-['']"
        >
          {subject}
        </button>
        <div className="min-w-0 lg:flex lg:gap-2">
          <div className="min-w-0 lg:max-w-[45%] lg:shrink-0">
            <p className="truncate text-sm text-muted">{email.from}</p>
          </div>
          {email.snippet && <p className="min-w-0 truncate text-sm text-faint">{email.snippet}</p>}
        </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 lg:mt-0 lg:max-w-88 lg:justify-end">
          <ConnectionChip connection={email.connection} colorIndex={colorIndex} />
          <Badge>{email.category}</Badge>
          <Badge tone={email.action === "needs_action" ? "warn" : "neutral"}>{ACTION_LABEL[email.action] ?? email.action}</Badge>
          {email.isArchived && <Badge tone="accent">Archived</Badge>}
          <span className="hidden text-xs text-muted sm:inline" title="How sure Shiori is about the label">
            {Math.round(email.confidence * 100)}% sure
          </span>
          <time className="text-xs text-muted" dateTime={email.processedAt} title={`Sorted ${absoluteTime(email.processedAt)}`}>
            {relativeTime(email.processedAt)}
          </time>
        </div>
      </div>
      <div className="relative z-10 flex shrink-0 items-center">
        <IconButton
          icon={Star}
          filled={email.isImportant}
          busy={busy}
          label={`${email.isImportant ? "Unstar" : "Star"} ${subject}`}
          onClick={() => onAction(email, email.isImportant ? "unstar" : "star")}
        />
        <IconButton
          icon={email.isArchived ? ArchiveRestore : Archive}
          busy={busy}
          label={`${email.isArchived ? "Unarchive" : "Archive"} ${subject}`}
          onClick={() => onAction(email, email.isArchived ? "unarchive" : "archive")}
        />
      </div>
    </li>
  );
};

export default memo(EmailRow);
