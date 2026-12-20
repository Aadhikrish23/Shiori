import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { EmailDetail, EmailListItem } from "../../../services/emailService";
import { saveReplyDraft, suggestReply } from "../../../services/replyService";
import type { ReplyTone, SavedDraft } from "../../../services/replyService";
import { useAuthStore } from "../../../store/authStore";
import { toReplyFailure } from "../lib/replyFailure";
import type { ReplyFailure } from "../lib/replyFailure";
import { messageKeys } from "../queryKeys";
import { useEmailDetail } from "./useEmailDetail";

/** The backend refuses a draft body outside 1 to 10000 characters (plan R5). */
export const MAX_DRAFT_CHARS = 10_000;

/** Characters as the backend counts them: code points, so an emoji is one, not two UTF-16 units. */
export const countChars = (text: string) => Array.from(text).length;

export type ReplyPhase = "idle" | "loading" | "ready";
export type SavedState = Pick<SavedDraft, "savedIn" | "savedAt" | "openUrl">;

/**
 * Everything the "Reply" section of the message drawer needs, for one message of one mailbox. The state lives here, in
 * the component that uses it (no store): the suggestion text, the tone and the failures are never kept anywhere else, so
 * closing the drawer or opening another message starts clean. The only cached item is `replyDraft` inside the message
 * detail query (account-scoped, cleared by resetSession), which is how "Draft saved" survives closing the drawer.
 *
 * Rules: one request in flight per kind (a second press sends nothing); a generation can be canceled and is canceled
 * when the section unmounts; an answer that arrives after the signed-in account changed is dropped. Nothing is ever sent.
 */
export const useReplySuggestion = (email: EmailListItem) => {
  const { connectionId, externalId } = email;
  const queryClient = useQueryClient();
  const detail = useEmailDetail(connectionId, externalId);

  const [loading, setLoading] = useState(false);
  const [hasResult, setHasResult] = useState(false);
  const [readyCount, setReadyCount] = useState(0);
  const [tone, setTone] = useState<ReplyTone>("neutral");
  const [text, setTextValue] = useState("");
  const [generated, setGenerated] = useState("");
  const [failure, setFailure] = useState<ReplyFailure | null>(null);
  const [saving, setSaving] = useState(false);
  /** The save was refused because the message has no address to reply to: retrying cannot work until a new suggestion or message. */
  const [noAddress, setNoAddress] = useState(false);
  const [savedNow, setSavedNow] = useState<SavedState | null>(null);
  /** The text of the last successful save in this drawer; null when nothing was saved here (a draft may still exist). */
  const [savedText, setSavedText] = useState<string | null>(null);
  const [suggestedCanDraft, setSuggestedCanDraft] = useState<boolean | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [confirmingReplace, setConfirmingReplace] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const controller = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const alive = useRef(true);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
      clearTimeout(copiedTimer.current);
    };
  }, []);

  const run = useCallback(async () => {
    if (controller.current) return; // one generation at a time
    const accountId = useAuthStore.getState().user?.id;
    if (!accountId) return;
    const ac = new AbortController();
    controller.current = ac;
    const stale = () => useAuthStore.getState().user?.id !== accountId;
    const dropped = () => {
      setLoading(false);
      setAnnouncement("");
    };
    setFailure(null);
    setConfirmingReplace(false);
    setLoading(true);
    setAnnouncement("Writing a reply");
    try {
      const res = await suggestReply(connectionId, externalId, tone, ac.signal);
      // Dropped when the person canceled, left the message, or another account took over this tab meanwhile.
      if (!alive.current || ac.signal.aborted) return;
      if (stale()) return dropped();
      setTextValue(res.suggestion.body);
      setGenerated(res.suggestion.body);
      setNoAddress(false);
      setSuggestedCanDraft(res.canDraft);
      setHasResult(true);
      setReadyCount((n) => n + 1);
      setLoading(false);
      setAnnouncement("Reply ready");
    } catch (err) {
      if (!alive.current || ac.signal.aborted) return;
      if (stale()) return dropped(); // an answer about another account's session says nothing to this one
      const failed = toReplyFailure(err, "suggest");
      if (failed === "canceled") return;
      setFailure(failed);
      setLoading(false);
      setAnnouncement("");
    } finally {
      if (controller.current === ac) controller.current = null;
    }
  }, [connectionId, externalId, tone]);

  const dirty = hasResult && text !== generated;
  /** Typed edits that exist nowhere else: not the suggestion as it came, and not the text of the last save. */
  const dirtyForClose = dirty && text !== savedText;

  const generate = useCallback(async () => {
    if (controller.current) return;
    if (hasResult && dirty) {
      setConfirmingReplace(true); // the person's edits are never thrown away without asking
      return;
    }
    await run();
  }, [dirty, hasResult, run]);

  const confirmReplace = useCallback(() => {
    setConfirmingReplace(false);
    void run();
  }, [run]);

  const keepEdits = useCallback(() => setConfirmingReplace(false), []);

  const cancel = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setLoading(false);
    setAnnouncement("Canceled");
  }, []);

  const save = useCallback(async () => {
    if (savingRef.current) return;
    const body = text;
    if (noAddress || !body.trim() || countChars(body) > MAX_DRAFT_CHARS) return;
    const accountId = useAuthStore.getState().user?.id;
    if (!accountId) return;
    savingRef.current = true;
    setSaving(true);
    setFailure(null);
    setAnnouncement("");
    try {
      const { draft } = await saveReplyDraft(connectionId, externalId, body);
      const replyDraft: SavedState = { savedIn: draft.savedIn, savedAt: draft.savedAt, openUrl: draft.openUrl };
      // The draft exists in the mailbox even if the person has left the message: remember it in the detail cache, so
      // reopening the drawer shows "Draft saved". Not when another account has signed in since the request left.
      if (useAuthStore.getState().user?.id === accountId) {
        queryClient.setQueryData<EmailDetail>(messageKeys.detail(accountId, connectionId, externalId), (d) => d && { ...d, replyDraft });
        if (alive.current) {
          setSavedNow(replyDraft);
          setSavedText(body);
          setAnnouncement("Draft saved");
        }
      }
    } catch (err) {
      if (!alive.current || useAuthStore.getState().user?.id !== accountId) return;
      const failed = toReplyFailure(err, "save");
      if (failed !== "canceled") {
        setFailure(failed);
        if (failed.kind === "no_address") setNoAddress(true);
      }
    } finally {
      savingRef.current = false;
      if (alive.current) setSaving(false);
    }
  }, [connectionId, externalId, noAddress, queryClient, text]);

  const copy = useCallback(async () => {
    if (!text) return;
    setAnnouncement("");
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(text);
      if (!alive.current) return;
      setCopied(true);
      setAnnouncement("Copied");
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      if (!alive.current) return;
      setCopyFailed(true);
      setAnnouncement("Could not copy");
    }
  }, [text]);

  const retry = useCallback(() => {
    if (failure?.step === "save") void save();
    else void run();
  }, [failure, run, save]);

  const setText = useCallback((value: string) => {
    setTextValue(value);
    setCopyFailed(false);
  }, []);

  const data = detail.data;
  return {
    /** False while the message detail is loading or failed: the section renders nothing then. */
    available: !!data,
    /** A suggestion was shown at least once (kept while a new one is being written). */
    hasResult,
    phase: (loading ? "loading" : hasResult ? "ready" : "idle") as ReplyPhase,
    /** Counts finished suggestions; the section moves focus to the text each time it changes. */
    readyCount,
    tone,
    setTone,
    text,
    setText,
    dirty,
    dirtyForClose,
    savedText,
    failure,
    dismissFailure: () => setFailure(null),
    retry,
    saving,
    noAddress,
    saved: savedNow ?? data?.replyDraft ?? null,
    canDraft: suggestedCanDraft ?? data?.canDraft ?? false,
    announcement,
    confirmingReplace,
    copied,
    copyFailed,
    generate,
    confirmReplace,
    keepEdits,
    cancel,
    save,
    copy,
  };
};
