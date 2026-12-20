import API from "./api";

// Reply suggestions (phase 3). Two explicit steps, both about one message of one mailbox, and nothing is ever sent:
// `suggestReply` asks the assistant for text and returns it (nothing is stored), `saveReplyDraft` saves the person's own
// edited text as a draft in the mailbox the mail arrived in.

export type ReplyTone = "neutral" | "friendly" | "formal" | "brief";

export const REPLY_TONES: { value: ReplyTone; label: "Neutral" | "Friendly" | "Formal" | "Brief" }[] = [
  { value: "neutral", label: "Neutral" },
  { value: "friendly", label: "Friendly" },
  { value: "formal", label: "Formal" },
  { value: "brief", label: "Brief" },
];

export interface SavedDraft {
  /** The mail provider that holds the draft, e.g. "gmail". */
  savedIn: string;
  savedAt: string;
  openUrl: string | null;
  /** The one address the draft is addressed to. */
  to: string;
  /** True when an earlier draft of this message was replaced instead of a new one being made. */
  updated: boolean;
}

export interface SuggestedReply {
  suggestion: { subject: string; body: string };
  canDraft: boolean;
}

const enc = encodeURIComponent;

/** POST /email/:connectionId/:id/suggest-reply. `signal` lets the caller cancel the wait. */
export const suggestReply = async (
  connectionId: string,
  id: string,
  tone: ReplyTone,
  signal?: AbortSignal,
): Promise<SuggestedReply> => {
  const res = await API.post<SuggestedReply>(`/email/${enc(connectionId)}/${enc(id)}/suggest-reply`, { tone }, { signal });
  return res.data;
};

/** POST /email/:connectionId/:id/reply-draft. Only the text goes up; the backend derives subject, address and thread. */
export const saveReplyDraft = async (connectionId: string, id: string, body: string): Promise<{ draft: SavedDraft }> => {
  const res = await API.post<{ draft: SavedDraft }>(`/email/${enc(connectionId)}/${enc(id)}/reply-draft`, { body });
  return res.data;
};
