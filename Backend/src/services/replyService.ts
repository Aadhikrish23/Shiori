import type { Connection } from "../repositories/connectionRepo";
import * as messageService from "./messageService";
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
    canDraft: provider.capabilities.canDraft && typeof provider.saveReplyDraft === "function",
  };
}
