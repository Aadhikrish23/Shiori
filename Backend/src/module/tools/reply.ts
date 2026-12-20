import type { ReadTool, WriteTool } from "../contract";
import * as replyDraftRepo from "../../repositories/replyDraftRepo";
import * as connectionRepo from "../../repositories/connectionRepo";
import * as messageService from "../../services/messageService";
import * as replyService from "../../services/replyService";
import { DraftNotSupported, NoReplyAddress } from "../../services/providers";
import { ProblemError } from "../contract";
import { extractAddress, flattenHeaderText, TONES } from "../../utils/replyText";
import type { Budget } from "../budget";
import {
  MAX_MESSAGE_ID,
  accountOf,
  asInput,
  badRequest,
  connectionOf,
  decodeToken,
  encodeToken,
  inTool,
  messageIdOf,
  oneLine,
  optionalOneOf,
  requiredString,
  tokenText,
  tokenUuid,
  type Input,
} from "./common";

// ---------- suggest_reply ----------

// Text only: the service reads one message, asks the AI service once and returns the text. Nothing is stored and no draft
// is saved; the person decides what to do with it. The mail the model reads is untrusted, and so is its answer.
export const suggestReplyTool = (budget: Budget): ReadTool => ({
  effect: "read",
  run: ({ auth, input }) =>
    inTool("shiori.suggest_reply", async () => {
      const args = asInput(input);
      const messageId = messageIdOf(args);
      const tone = optionalOneOf(args, "tone", TONES) ?? "neutral";
      const account = await accountOf(auth);
      const connection = await connectionOf(account, args);
      // Counted once the call is known to be well formed and the mailbox is the caller's, right before the AI is asked.
      budget.take(auth);
      const { suggestion, canDraft } = await replyService.suggest(connection, messageId, tone);
      return {
        data: { suggestion: { subject: suggestion.subject, body: suggestion.body }, canDraft },
        untrusted: ["suggestion.subject", "suggestion.body"],
      };
    }),
});

// ---------- create_draft ----------

const MAX_DRAFT_CHARS = replyService.MAX_DRAFT_CHARS;
const SUBJECT_IN_DESCRIPTION = 80;
const PREVIEW_IN_DESCRIPTION = 200;

// The draft text as the person gave it, trimmed, 1 to 10000 code points (the same rule saveDraft applies).
function draftBodyOf(args: Input): string {
  const text = requiredString(args, "body", MAX_DRAFT_CHARS * 2 + 2).trim();
  const length = Array.from(text).length;
  if (length < 1 || length > MAX_DRAFT_CHARS) throw badRequest(`body must be 1 to ${MAX_DRAFT_CHARS} characters.`);
  return text;
}

export const createDraft: WriteTool = {
  effect: "write",

  // Writes nothing: reads the message (to name who the reply goes to and what it answers) and builds the description in code.
  // Every part that comes from the mail is cut and put on one line; the model's words never become the description.
  propose: ({ auth, input }) =>
    inTool("shiori.create_draft", async () => {
      const args = asInput(input);
      const messageId = messageIdOf(args);
      const body = draftBodyOf(args);
      const account = await accountOf(auth);
      const connection = await connectionOf(account, args);
      const provider = await messageService.getProvider(connection.id);
      if (!replyService.canDraftWith(provider)) throw new DraftNotSupported();
      const message = await provider.getMessage(messageId);
      // The address saveReplyDraft will use (Reply-To before From), not just the From of the mail.
      const to = provider.replyAddress ? await provider.replyAddress(messageId) : extractAddress(flattenHeaderText(message.from));
      if (!to) throw new NoReplyAddress();
      return {
        description:
          `Save a reply draft in ${oneLine(connection.address, 254)} to ${oneLine(to, 254)}, ` +
          `re: ${oneLine(message.subject, SUBJECT_IN_DESCRIPTION)}; ` +
          `first ${PREVIEW_IN_DESCRIPTION} characters: ${oneLine(body, PREVIEW_IN_DESCRIPTION)}`,
      };
    }),

  // Does the write the description named, from the input again (identity and ownership are checked afresh, not taken from
  // the proposal). Gmail gets users.drafts.create or users.drafts.update, never send.
  confirm: ({ auth, input }) =>
    inTool("shiori.create_draft", async () => {
      const args = asInput(input);
      const messageId = messageIdOf(args);
      const body = draftBodyOf(args);
      const account = await accountOf(auth);
      const connection = await connectionOf(account, args);
      const saved = await replyService.saveDraft(connection, messageId, body);
      return {
        result: { draft: { updated: saved.updated, openUrl: saved.openUrl, savedIn: saved.savedIn } },
        // Only a draft this step made can be undone: an updated one belonged to the person before.
        ...(saved.updated
          ? {}
          : { undoToken: encodeToken("draft", { c: connection.id, m: messageId, d: saved.draftId }) }),
      };
    }),

  // Deletes the one draft the token names (users.drafts.delete) and forgets its row. The caller must own the connection,
  // the row must still point at that very draft, and a token that does not fit leaves everything as it is.
  undo: ({ auth, undoToken }) =>
    inTool("shiori.create_draft", async () => {
      const token = decodeToken(undoToken, "draft");
      const connectionId = tokenUuid(token, "c");
      const messageId = tokenText(token, "m", MAX_MESSAGE_ID);
      const draftId = tokenText(token, "d", 256);
      const account = await accountOf(auth);
      const connection = await connectionRepo.findOwned(account.id, connectionId);
      if (!connection) return;
      const row = await replyDraftRepo.find(connection.id, messageId);
      if (!row || row.providerDraftId !== draftId) return;
      const provider = await messageService.getProvider(connection.id);
      if (!provider.capabilities.canDraft || !provider.deleteReplyDraft) {
        throw new ProblemError(422, "draft_not_supported", "This mailbox cannot delete reply drafts.");
      }
      await provider.deleteReplyDraft(draftId);
      await replyDraftRepo.remove(connection.id, messageId, draftId);
    }),
};

