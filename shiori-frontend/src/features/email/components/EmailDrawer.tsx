import { Archive, ArchiveRestore, ExternalLink, Star } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import Badge from "../../../shared/ui/components/Badge";
import Button from "../../../shared/ui/components/Button";
import { buttonClasses } from "../../../shared/ui/buttonClasses";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import Dialog from "../../../shared/ui/components/Dialog";
import LinkButton from "../../../shared/ui/components/LinkButton";
import Notice from "../../../shared/ui/components/Notice";
import Skeleton from "../../../shared/ui/components/Skeleton";
import type { EmailAction, EmailListItem } from "../../../services/emailService";
import { apiStatus } from "../../connections/apiError";
import { useEmailDetail } from "../hooks/useEmailDetail";
import { useMessageActions } from "../hooks/useMessageActions";
import type { ActionFailure, MessageAction } from "../hooks/useMessageActions";
import { buildSrcDoc, hasRemoteImages, looksLikeHtml } from "../lib/messageHtml";
import ActionNotice from "./ActionNotice";
import ReplySuggestion from "./ReplySuggestion";
import { useAppPath } from "../../../plugin/useAppPath";
import { useHostedRoot } from "../../../plugin/useHostedRoot";

const ACTION_LABEL: Record<EmailAction, string> = {
  needs_action: "Needs action",
  waiting: "Waiting",
  info: "Info",
  noise: "Noise",
};

interface Props {
  email: EmailListItem | null;
  colorIndex: number;
  onClose: () => void;
  /** The message changed on the server (starred, archived ...): the list behind the drawer follows. */
  onUpdate: (updated: EmailListItem) => void;
}

/** The preview that came with the list row: shown while the full body loads, and when it cannot be loaded. */
const Preview = ({ text }: { text: string }) =>
  text ? <p className="whitespace-pre-wrap break-words rounded-control border border-line bg-rail p-3 text-base text-muted">{text}</p> : null;

/**
 * A sandboxed frame cannot tell its parent how tall its content is, so the height is an estimate from the markup:
 * about one 26 px line per 60 characters of text, 32 px per block element (they carry margins), 220 px per picture. It
 * never goes below 40% or above 60% of the screen (a longer message scrolls inside the frame), so a short note is not a
 * tall empty white box and a long one is not cut off at a scrap.
 */
const frameHeight = (html: string) => {
  const text = html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const blocks = (html.match(/<(?:p|div|br|li|tr|h[1-6]|blockquote)\b/gi) ?? []).length;
  const pictures = (html.match(/<img\b/gi) ?? []).length;
  const px = Math.ceil(text.length / 60) * 26 + blocks * 32 + pictures * 220 + 48;
  return `clamp(40vh, ${px}px, 60vh)`;
};

const Body = ({ email }: { email: EmailListItem }) => {
  const appPath = useAppPath();
  const detail = useEmailDetail(email.connectionId, email.externalId);
  const [showImages, setShowImages] = useState(false);
  // Inside Hina the page's security policy only allows a few fixed image hosts, and mail pictures come from any host: the
  // frame is expected to block them whatever the button did (a srcdoc frame inherits the page policy, per the CSP
  // specification; not run in a browser). So hosted, there is no button, only a plain note.
  const hosted = useHostedRoot() !== undefined;

  if (detail.isPending) {
    return (
      <div className="flex flex-col gap-3">
        <span role="status" className="sr-only">
          Loading message
        </span>
        <Preview text={email.snippet} />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-full" />
      </div>
    );
  }

  if (detail.isError) {
    const status = apiStatus(detail.error);
    const needsReconnect = status === 409;
    return (
      <div className="flex flex-col gap-3">
        {status === 404 ? (
          // Deleted in the mailbox (or never there): nothing to retry.
          <Notice tone="warn" urgent title="This message is no longer in the mailbox.">
            This is the preview from the last time Shiori read it.
          </Notice>
        ) : needsReconnect ? (
          <Notice
            tone="warn"
            urgent
            title={`${email.connection.address} needs to be reconnected`}
            action={
              <LinkButton to={appPath("/settings")} size="sm" variant="secondary">
                Reconnect in Settings
              </LinkButton>
            }
          >
            Gmail rejected the saved sign-in, so the full message cannot be loaded. This is the preview.
          </Notice>
        ) : (
          <Notice
            tone="danger"
            title="Could not load the full message"
            action={
              <Button size="sm" variant="secondary" onClick={() => void detail.refetch()}>
                Try again
              </Button>
            }
          >
            This is the preview. Check your connection and try again.
          </Notice>
        )}
        <Preview text={email.snippet} />
      </div>
    );
  }

  const body = detail.data.body || detail.data.snippet || email.snippet;
  if (!looksLikeHtml(body)) {
    // Plain text goes in as a React text node: it is escaped, so tags in it stay visible words.
    return <div className="whitespace-pre-wrap break-words rounded-control border border-line bg-rail p-4 text-base text-ink">{body}</div>;
  }

  return (
    <div className="flex flex-col gap-3">
      {hasRemoteImages(body) && hosted && (
        <Notice tone="info" title="Pictures from other sites are not loaded">
          Images are not loaded in Hina.
        </Notice>
      )}
      {hasRemoteImages(body) && !hosted && !showImages && (
        <Notice
          tone="info"
          title="Pictures from other sites are not loaded"
          action={
            <Button size="sm" variant="secondary" onClick={() => setShowImages(true)}>
              Show images
            </Button>
          }
        >
          Senders can see when a picture is loaded.
        </Notice>
      )}
      {/*
        Mail HTML is untrusted. `sandbox=""` removes every permission (no scripts, no forms, no popups, no same-origin).
        A sandboxed frame can still navigate itself, so buildSrcDoc also strips `href`, `target` and `ping` from every
        link (checked in e2e/inbox.spec.ts): links inside a body do nothing, and "Open in Gmail" is the way to follow
        them. The srcDoc also carries a CSP.
      */}
      <iframe
        title="Message body"
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={buildSrcDoc(body, showImages)}
        style={{ height: frameHeight(body) }}
        className="w-full rounded-control border border-line bg-white"
      />
    </div>
  );
};

/**
 * One message in a side panel (a Dialog: focus trapped, Esc closes, focus returns to the row's subject). Shows its
 * mailbox chip, star and archive with their own errors, and the body from GET /email/:connectionId/:id.
 */
const EmailDrawer = ({ email, colorIndex, onClose, onUpdate }: Props) => {
  const { perform, isBusy } = useMessageActions();
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  // Typed edits in the reply section exist nowhere else: closing (Esc, scrim, X) asks first instead of dropping them.
  const dirtyRef = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const onDirtyChange = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
    if (!dirty) setLeaving(false);
  }, []);
  const requestClose = () => {
    if (!dirtyRef.current) onClose();
    else setLeaving((asking) => !asking); // asked already: Esc or the scrim again means "Keep editing", not a second question
  };
  const discard = () => {
    dirtyRef.current = false;
    setLeaving(false);
    onClose();
  };

  const run = async (action: MessageAction) => {
    if (!email) return;
    setFailure(null);
    const result = await perform(email, action);
    if (!result) return;
    if (result.ok) onUpdate(result.item);
    else setFailure(result.failure);
  };

  const subject = email?.subject || "(No subject)";
  const busy = email ? isBusy(email) : false;

  return (
    <Dialog open={!!email} onClose={requestClose} title={subject} variant="side">
      {email && (
        <div className="flex flex-col gap-4 p-5 pt-3">
          <div className="min-w-0">
            <p className="break-words text-base text-muted">{email.from}</p>
            {/* The chip is long, so it has its own line; the short facts share the next one and wrap together. */}
            <div className="mt-2 flex min-w-0 flex-col items-start gap-1.5">
              <ConnectionChip connection={email.connection} colorIndex={colorIndex} />
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <Badge>{email.category}</Badge>
                <Badge tone={email.action === "needs_action" ? "warn" : "neutral"}>{ACTION_LABEL[email.action] ?? email.action}</Badge>
                {email.isArchived && <Badge tone="accent">Archived</Badge>}
                <span className="text-xs text-muted">{Math.round(email.confidence * 100)}% sure</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void run(email.isImportant ? "unstar" : "star")}>
              <Star size={16} strokeWidth={1.75} aria-hidden="true" className={email.isImportant ? "fill-current text-accent" : undefined} />
              {email.isImportant ? "Unstar" : "Star"}
            </Button>
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void run(email.isArchived ? "unarchive" : "archive")}>
              {email.isArchived ? <ArchiveRestore size={16} strokeWidth={1.75} aria-hidden="true" /> : <Archive size={16} strokeWidth={1.75} aria-hidden="true" />}
              {email.isArchived ? "Unarchive" : "Archive"}
            </Button>
            <a
              href={`https://mail.google.com/mail/?authuser=${encodeURIComponent(email.connection.address)}#all/${encodeURIComponent(email.externalId)}`}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClasses("ghost", "sm")}
            >
              <ExternalLink size={16} strokeWidth={1.75} aria-hidden="true" />
              Open in Gmail
            </a>
          </div>

          {failure && <ActionNotice failure={failure} onDismiss={() => setFailure(null)} />}

          <Body key={`${email.connectionId}/${email.externalId}`} email={email} />

          <ReplySuggestion
            key={`reply:${email.connectionId}/${email.externalId}`}
            email={email}
            onDirtyChange={onDirtyChange}
            leaveRequested={leaving}
            onDiscard={discard}
            onKeepEditing={() => setLeaving(false)}
          />
        </div>
      )}
    </Dialog>
  );
};

export default EmailDrawer;
