import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import { absoluteTime, relativeTime } from "../../connections/format";
import type { EmailListItem } from "../../../services/emailService";
import { senderName } from "../senderName";

interface Props {
  label: string;
  emails: EmailListItem[];
  colors: Record<string, number>;
  onOpen: (email: EmailListItem) => void;
}

/** One line per message: which mailbox, who, what. The subject opens it and stretches over the row. */
const MailRows = ({ label, emails, colors, onOpen }: Props) => (
  <ul aria-label={label} className="divide-y divide-line overflow-hidden rounded-panel border border-line bg-surface">
    {emails.map((email) => (
      <li
        key={email.id}
        className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-2.5 hover:bg-[color-mix(in_srgb,var(--text)_4%,transparent)] md:grid-cols-[11rem_minmax(0,1fr)_auto]"
      >
        <span className="col-span-2 min-w-0 md:col-span-1">
          <ConnectionChip connection={email.connection} colorIndex={colors[email.connectionId] ?? 0} />
        </span>
        <p className="min-w-0 truncate text-base">
          <span className="font-semibold text-ink">{senderName(email.from)}</span>{" "}
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => onOpen(email)}
            className="-my-3 py-3 text-left text-ink after:absolute after:inset-0 after:content-['']"
          >
            {email.subject || "(No subject)"}
          </button>{" "}
          <span className="text-sm text-faint">{email.snippet}</span>
        </p>
        <time className="text-xs text-muted" dateTime={email.processedAt} title={`Sorted ${absoluteTime(email.processedAt)}`}>
          {relativeTime(email.processedAt)}
        </time>
      </li>
    ))}
  </ul>
);

export default MailRows;
