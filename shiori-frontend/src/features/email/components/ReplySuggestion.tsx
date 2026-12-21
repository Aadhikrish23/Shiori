import { Check, Copy, ExternalLink } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { REPLY_TONES } from "../../../services/replyService";
import type { ReplyTone } from "../../../services/replyService";
import type { EmailListItem } from "../../../services/emailService";
import { buttonClasses } from "../../../shared/ui/buttonClasses";
import Button from "../../../shared/ui/components/Button";
import DismissButton from "../../../shared/ui/components/DismissButton";
import Field, { Select, Textarea } from "../../../shared/ui/components/Field";
import LinkButton from "../../../shared/ui/components/LinkButton";
import Notice from "../../../shared/ui/components/Notice";
import { providerLabel } from "../../../shared/ui/providerIcons";
import { MAX_DRAFT_CHARS, countChars, useReplySuggestion } from "../hooks/useReplySuggestion";
import { safeDraftUrl } from "../lib/draftUrl";
import { hasPlaceholders } from "../lib/placeholders";
import type { ReplyFailure } from "../lib/replyFailure";
import { useAppPath } from "../../../plugin/useAppPath";
import { useHostedRoot } from "../../../plugin/useHostedRoot";

/**
 * What a failure says. Chosen by the kind of failure and the step only: the server's own message text is never shown
 * (it may name things the person never asked about, and it is not written for them).
 */
const failureText = (f: ReplyFailure, address: string) => {
  switch (f.kind) {
    case "reconnect":
      return { title: `${address} needs to be reconnected`, body: "Nothing was changed.", warn: true, reconnect: true };
    case "gone":
      return { body: `This message is no longer in ${address}.`, warn: true };
    case "no_address":
      return { body: "This message has no address to reply to.", warn: true };
    case "cannot_draft":
      return { body: "This mailbox cannot save drafts. Copy the reply instead.", warn: true };
    case "rate_limited":
      return { body: "You asked for many replies in a short time. Try again in a few minutes.", warn: true };
    case "unavailable":
      if (f.step === "suggest") return { body: "The reply assistant is not available right now. Nothing was changed. Try again in a moment.", retry: true };
      break;
    case "bad_answer":
      if (f.step === "suggest") return { body: "The assistant did not give a usable reply. Try again.", retry: true };
      break;
    default:
  }
  return f.step === "save"
    ? { body: "Could not save the draft. Nothing was changed.", retry: true }
    : { body: "Could not write the reply. Nothing was changed. Try again.", retry: true };
};

const FailureNotice = ({
  failure,
  address,
  onRetry,
  onDismiss,
}: {
  failure: ReplyFailure;
  address: string;
  onRetry: () => void;
  onDismiss: () => void;
}) => {
  const appPath = useAppPath();
  const t = failureText(failure, address);
  return (
    <Notice
      tone={t.warn ? "warn" : "danger"}
      urgent
      title={t.title}
      action={
        <div className="flex flex-wrap items-center gap-2">
          {t.reconnect && (
            <LinkButton to={appPath("/settings")} size="sm" variant="secondary">
              Reconnect in Settings
            </LinkButton>
          )}
          {t.retry && (
            <Button size="sm" variant="secondary" onClick={onRetry}>
              Try again
            </Button>
          )}
          <DismissButton onClick={onDismiss} />
        </div>
      }
    >
      {t.body}
    </Notice>
  );
};

interface Props {
  email: EmailListItem;
  /** Tells the drawer whether the person has typed edits that exist nowhere else (it asks before closing then). */
  onDirtyChange?: (dirty: boolean) => void;
  /** The drawer was asked to close while there are such edits: ask what to do instead of discarding them. */
  leaveRequested?: boolean;
  /** "Discard": the person agreed to lose the edits, the drawer may close. */
  onDiscard?: () => void;
  /** "Keep editing": stay. */
  onKeepEditing?: () => void;
}

/**
 * "Reply" in the message drawer: choose a tone, ask the assistant for a reply, edit the plain text, copy it, or save it as
 * a draft in the mailbox the mail arrived in. There is no send action anywhere: the person sends from their mailbox.
 * Mount it with a `key` of connection and message, so another message starts clean and leaving aborts the request.
 */
const ReplySuggestion = ({ email, onDirtyChange, leaveRequested = false, onDiscard, onKeepEditing }: Props) => {
  const r = useReplySuggestion(email);
  const uid = useId();
  const rootRef = useRef<HTMLElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const lastReady = useRef(0);

  // A finished suggestion puts the cursor in the text, ready to edit. Only when focus is still where the person pressed
  // the button (or nowhere): someone who has already moved on to Copy, Save or the message is not pulled back.
  // Inside a host page, focus anywhere outside the app (the host's own controls) is the host's and is never taken back.
  const hostRoot = useHostedRoot();
  useEffect(() => {
    if (r.readyCount > lastReady.current) {
      lastReady.current = r.readyCount;
      const doc = hostRoot?.ownerDocument ?? document;
      const active = doc.activeElement;
      const panel = rootRef.current?.closest('[role="dialog"]');
      const hosts = !!hostRoot && !!active && active !== doc.body && !hostRoot.contains(active);
      if (!hosts && (!active || active === doc.body || active === panel || active.hasAttribute("data-reply-generate"))) textRef.current?.focus();
    }
  }, [r.readyCount, hostRoot]);

  const dirtyForClose = r.dirtyForClose;
  useEffect(() => {
    onDirtyChange?.(dirtyForClose);
  }, [dirtyForClose, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const showLeave = leaveRequested && dirtyForClose;
  const leaveRef = useRef<HTMLDivElement>(null);
  const wasLeaving = useRef(false);
  useEffect(() => {
    if (showLeave) {
      leaveRef.current?.scrollIntoView({ block: "nearest" });
      leaveRef.current?.querySelector<HTMLElement>("[data-reply-keep]")?.focus();
    } else if (wasLeaving.current && dirtyForClose) {
      textRef.current?.focus(); // the question was answered with "stay" (button, Esc or the scrim): back to the text
    }
    wasLeaving.current = showLeave;
  }, [showLeave, dirtyForClose]);

  if (!r.available) return null;

  const loading = r.phase === "loading";
  const hasText = r.hasResult;
  const address = email.connection.address;
  const mailbox = providerLabel(email.connection.provider);
  const draftUrl = safeDraftUrl(r.saved?.openUrl);
  const overBy = countChars(r.text) - MAX_DRAFT_CHARS;
  const canSave = r.canDraft && !r.noAddress && r.text.trim() !== "" && overBy <= 0;
  const failureHere = (step: ReplyFailure["step"]) => (r.failure?.step === step ? r.failure : null);

  // Controls that stay mounted for the whole life of the section, so focus can always land on one of them.
  const focusOn = (attr: "data-reply-generate" | "data-reply-save") => {
    const el = rootRef.current?.querySelector<HTMLElement>(`[${attr}]`) ?? rootRef.current?.querySelector<HTMLElement>("[data-reply-generate]");
    el?.focus();
  };
  const onCancel = () => {
    r.cancel();
    focusOn("data-reply-generate");
  };
  const homeOf = (f: ReplyFailure) => (f.step === "save" ? "data-reply-save" : "data-reply-generate");
  const onRetry = () => {
    const f = r.failure;
    r.retry();
    if (f) focusOn(homeOf(f)); // the notice goes away with the press; focus stays on a control that is still there
  };
  const onDismissFailure = () => {
    const f = r.failure;
    r.dismissFailure();
    if (f) focusOn(homeOf(f));
  };

  const notice = (f: ReplyFailure) => <FailureNotice failure={f} address={address} onRetry={onRetry} onDismiss={onDismissFailure} />;
  const suggestFailure = failureHere("suggest");
  const saveFailure = failureHere("save");

  return (
    <section ref={rootRef} aria-labelledby={`${uid}-title`} className="flex flex-col gap-3 border-t border-line pt-4">
      <div>
        <h3 id={`${uid}-title`} className="text-md font-semibold text-ink">
          Reply
        </h3>
        <p className="mt-0.5 max-w-[62ch] text-pretty text-sm text-muted">Nothing is sent. The message text goes to the reply assistant when you press the button, and Shiori keeps no copy.</p>
      </div>

      {/* One always-present polite live region: the few things worth saying, not a progress feed. */}
      <p role="status" aria-live="polite" className="sr-only">
        {r.announcement}
      </p>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <Field label="Tone" className="sm:w-44">
          <Select value={r.tone} onChange={(e) => r.setTone(e.target.value as ReplyTone)} disabled={loading}>
            {REPLY_TONES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            data-reply-generate
            variant={hasText ? "secondary" : "primary"}
            loading={loading}
            onClick={() => void r.generate()}
            className="w-full sm:w-auto"
          >
            {loading ? "Writing a reply" : hasText ? "Suggest again" : "Suggest reply"}
          </Button>
          {loading && (
            <Button variant="secondary" onClick={onCancel} className="w-full sm:w-auto">
              Cancel
            </Button>
          )}
        </div>
      </div>

      {suggestFailure && notice(suggestFailure)}

      {r.confirmingReplace && (
        <Notice
          tone="warn"
          title="Replace your edits with a new suggestion?"
          action={
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  r.confirmReplace();
                  focusOn("data-reply-generate"); // the row goes away with the press
                }}
              >
                Replace
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  r.keepEdits();
                  textRef.current?.focus();
                }}
              >
                Keep my edits
              </Button>
            </div>
          }
        />
      )}

      {hasText && (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${uid}-text`} className="text-base font-medium text-ink">
              Suggested reply (edit it before you use it)
            </label>
            <Textarea
              id={`${uid}-text`}
              ref={textRef}
              dir="auto"
              value={r.text}
              readOnly={loading}
              aria-busy={loading || undefined}
              aria-describedby={hasPlaceholders(r.text) ? `${uid}-placeholders` : undefined}
              onChange={(e) => r.setText(e.target.value)}
            />
            {hasPlaceholders(r.text) && (
              <p id={`${uid}-placeholders`} className="text-sm text-muted">
                This reply has [placeholders] to fill in before you send it.
              </p>
            )}
            {overBy > 0 && (
              <p className="text-sm text-danger">
                {overBy.toLocaleString("en")} characters too long to save as a draft ({MAX_DRAFT_CHARS.toLocaleString("en")} at most).
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button variant="secondary" disabled={r.text === ""} onClick={() => void r.copy()} className="w-full sm:w-auto">
              {r.copied ? <Check size={16} strokeWidth={1.75} aria-hidden="true" /> : <Copy size={16} strokeWidth={1.75} aria-hidden="true" />}
              {r.copied ? "Copied" : "Copy reply"}
            </Button>
            {r.canDraft && (
              <Button
                data-reply-save
                variant={r.saved ? "secondary" : "primary"}
                loading={r.saving}
                disabled={!canSave && !r.saving}
                onClick={() => void r.save()}
                className="w-full sm:w-auto"
              >
                {r.saving ? "Saving draft" : r.saved ? "Update draft" : `Save as draft in ${mailbox}`}
              </Button>
            )}
          </div>
          {r.canDraft && r.noAddress && (
            <p className="text-sm text-muted">No address to reply to, so there is no draft to save. Copy the reply instead.</p>
          )}
          {r.copyFailed && <p className="text-sm text-muted">Could not copy. Select the text and copy it yourself.</p>}
          {r.canDraft && r.saved && (
            <p className="text-sm text-muted">Replaces the saved draft with this text, including any edits made in {providerLabel(r.saved.savedIn)}.</p>
          )}
        </>
      )}

      {showLeave && (
        <div ref={leaveRef}>
          <Notice
            tone="warn"
            urgent
            title="Discard your edits?"
            action={
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => onDiscard?.()}>
                  Discard
                </Button>
                <Button
                  data-reply-keep
                  size="sm"
                  variant="ghost"
                  onClick={() => onKeepEditing?.()}
                >
                  Keep editing
                </Button>
              </div>
            }
          >
            These edits are not saved anywhere yet.
          </Notice>
        </div>
      )}

      {saveFailure && notice(saveFailure)}

      {r.saved && (
        <Notice
          tone="ok"
          announce={false}
          title={`Draft saved in ${providerLabel(r.saved.savedIn)}. Nothing was sent.`}
          action={
            draftUrl ? (
              <a href={draftUrl} target="_blank" rel="noopener noreferrer" className={buttonClasses("secondary", "sm")}>
                <ExternalLink size={16} strokeWidth={1.75} aria-hidden="true" />
                Open draft in {providerLabel(r.saved.savedIn)}
              </a>
            ) : undefined
          }
        >
          {hasText && r.text !== r.savedText ? "The saved draft differs from the text above." : undefined}
        </Notice>
      )}
    </section>
  );
};

export default ReplySuggestion;
