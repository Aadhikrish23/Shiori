import type { Connection } from "../repositories/connectionRepo";
import * as replyDraftRepo from "../repositories/replyDraftRepo";
import * as messageService from "./messageService";
import { DraftNotSupported } from "./providers";
import type { MailProvider, SavedReplyDraft } from "./providers";
import { AiBadAnswer } from "./aiErrors";
import type { ReplyAiInput } from "./aiService";
import { cleanModelText, isTone, prepareEmailForModel, replySubject } from "../utils/replyText";
import type { Tone } from "../utils/replyText";

// Reply suggestions. Callers (controllers, routes) go through here and never name a provider.
// Nothing about the email is logged or stored: the text is fetched, sent once and returned.

export type ReplySuggester = (data: ReplyAiInput, signal?: AbortSignal) => Promise<{ body: string }>;

let suggester: ReplySuggester | null = null;
// Tests replace the AI call here.
export const setReplySuggester = (fake: ReplySuggester | null) => {
  suggester = fake;
};

// The AI client is loaded on first use: it refuses to load without AI_SERVICE_URL.
const askAi: ReplySuggester = async (data, signal) =>
  suggester ? suggester(data, signal) : (await import("./aiService")).suggestReply(data, { signal });

// The person's input is wrong (400). The messages are ours, fixed, and hold nothing from the request.
export class BadReplyInput extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadReplyInput";
  }
}

export const MAX_DRAFT_CHARS = 10_000;

// A provider can save drafts when it says so and has the method (Microsoft will opt in the same way).
export const canDraftWith = (provider: MailProvider): boolean =>
  provider.capabilities.canDraft && typeof provider.saveReplyDraft === "function";

// Makes the 404 (no such message) and 409 (grant lost) answers come before any 400 or 422: the check order the
// UI relies on. Only used on those error paths; the happy paths find out as part of their own provider call.
export async function assertReadable(connection: Connection, externalId: string): Promise<MailProvider> {
  const provider = await messageService.getProvider(connection.id);
  await provider.getMessage(externalId);
  return provider;
}

// The tone of a request: omitted means neutral, anything else must be one of the four (after the 404 and 409 checks).
export async function toneOf(connection: Connection, externalId: string, raw: unknown): Promise<Tone> {
  if (raw === undefined) return "neutral";
  if (isTone(raw)) return raw;
  await assertReadable(connection, externalId);
  throw new BadReplyInput("tone must be neutral, friendly, formal or brief");
}

export async function suggest(
  connection: Connection,
  externalId: string,
  tone: Tone = "neutral",
  signal?: AbortSignal,
): Promise<{ suggestion: { subject: string; body: string }; canDraft: boolean }> {
  // The controller validates the tone; a bad one here is a bug, and guessing a tone would hide it.
  // Only an omitted tone means neutral.
  if (!isTone(tone)) throw new Error("Invalid tone");
  const provider = await messageService.getProvider(connection.id);
  const message = await provider.getMessage(externalId);

  // One email, size-capped, and only these three fields plus the tone: no thread, no tokens, no addresses
  // of the mailbox, no other message.
  const email = prepareEmailForModel(message);
  const answer = await askAi({ email, tone }, signal);

  const body = cleanModelText(answer.body);
  if (!body) throw new AiBadAnswer();
  return {
    suggestion: { subject: replySubject(message.subject), body },
    canDraft: canDraftWith(provider),
  };
}

// ---------- saving the person's (edited) text as a draft ----------

// Saves for one message run one after another: a double click or a second tab updates the draft the first
// one made instead of making another. Keyed by connection and message; the unique index is the backstop.
// Per process only, like the rate limiter. With two instances (or a restart mid-save) two saves for one message
// can run at once and make two drafts in the mailbox. And if the provider call succeeds but the reply_drafts row save then
// fails, the draft exists in the mailbox without a row, so the next save creates a duplicate. Both are known.
const queues = new Map<string, Promise<unknown>>();
function inQueue<T>(key: string, job: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(job);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key); // nothing waits behind this one any more
  });
  return run;
}

// Counted in characters (code points), after trim, not UTF-16 units.
function checkedDraftText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text || text.length > MAX_DRAFT_CHARS * 2) return null;
  return Array.from(text).length > MAX_DRAFT_CHARS ? null : text;
}

export type SavedDraft = SavedReplyDraft & { savedAt: Date; savedIn: string };

// Check order (the UI relies on it): message exists (404), grant fine (409), text valid (400), mailbox can draft
// (422), then the provider's own answers (no address to reply to: 422). The text is saved as typed, trimmed.
export async function saveDraft(connection: Connection, externalId: string, body: unknown): Promise<SavedDraft> {
  const provider = await messageService.getProvider(connection.id); // 409
  const text = checkedDraftText(body);
  if (text === null) {
    await provider.getMessage(externalId); // 404 or 409 first
    throw new BadReplyInput(`The draft must be 1 to ${MAX_DRAFT_CHARS} characters.`);
  }
  if (!canDraftWith(provider)) {
    await provider.getMessage(externalId);
    throw new DraftNotSupported();
  }
  return inQueue(`${connection.id}/${externalId}`, async () => {
    const existing = await replyDraftRepo.find(connection.id, externalId);
    // The provider falls back to a new draft when the stored one is gone (sent or deleted by the person).
    const saved = await provider.saveReplyDraft!(externalId, { body: text }, existing?.providerDraftId);
    // A link is kept only when it is https (never http:, javascript: or data:); the frontend checks it again.
    const openUrl = typeof saved.openUrl === "string" && saved.openUrl.startsWith("https://") ? saved.openUrl : null;
    const row = await replyDraftRepo.save(connection.workspaceId, connection.id, externalId, {
      providerDraftId: saved.draftId,
      openUrl,
    });
    return { ...saved, openUrl, savedAt: row.updatedAt, savedIn: provider.provider };
  });
}

// What the message detail says about drafts (one indexed lookup).
export async function draftState(
  connection: Connection,
  provider: MailProvider,
  externalId: string,
): Promise<{
  canDraft: boolean;
  replyDraft: { savedIn: string; savedAt: string; openUrl: string | null } | null;
}> {
  const row = await replyDraftRepo.find(connection.id, externalId);
  return {
    canDraft: canDraftWith(provider),
    replyDraft: row ? { savedIn: provider.provider, savedAt: row.updatedAt.toISOString(), openUrl: row.openUrl } : null,
  };
}
