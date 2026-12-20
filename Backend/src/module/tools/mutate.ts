import type { WriteTool } from "../contract";
import { EmailAction } from "../../generated/prisma/enums";
import * as connectionRepo from "../../repositories/connectionRepo";
import * as labelConfigRepo from "../../repositories/labelConfigRepo";
import * as processedMessageRepo from "../../repositories/processedMessageRepo";
import * as messageService from "../../services/messageService";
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
  notFound,
  oneLine,
  requiredString,
  tokenText,
  tokenUuid,
  type Input,
} from "./common";
import type { Account } from "../../repositories/accountRepo";
import type { Connection } from "../../repositories/connectionRepo";

const MAX_LABEL = 100;
const SUBJECT_IN_DESCRIPTION = 80;
const noSubject = "(no subject)";

// The processed message a write is about: it must be one Shiori has seen in the caller's connection, else 404.
async function processedOf(connection: Connection, messageId: string) {
  const row = await processedMessageRepo.findByMessage(connection.id, messageId);
  if (!row) throw notFound();
  return row;
}

// ---------- apply_label ----------

// The label to apply is looked up among the caller's own labels for this mailbox (case-insensitively) and the stored name
// is what is used from then on: a name that came out of a mail, or from the model, is only ever compared, never used as is.
async function ownLabel(account: Account, connection: Connection, args: Input) {
  const wanted = requiredString(args, "label", MAX_LABEL).toLowerCase(); // equal to a stored name, ignoring case; no trimming
  const labels = await labelConfigRepo.getLabelsForConnection(account.id, connection.id);
  const match = labels.find((l) => l.name.trim().toLowerCase() === wanted);
  if (!match) throw notFound();
  return match;
}

// The label ids Gmail gives its own labels are capital letters and underscores (INBOX, TRASH, CATEGORY_UPDATES). A token
// that names one is not ours.
const isSystemLabelId = (id: string) => /^[A-Z_]+$/.test(id);

export const applyLabel: WriteTool = {
  effect: "write",

  // Reads the database only: no mailbox is asked anything, and nothing is written.
  propose: ({ auth, input }) =>
    inTool("shiori.apply_label", async () => {
      const args = asInput(input);
      const messageId = messageIdOf(args);
      const account = await accountOf(auth);
      const connection = await connectionOf(account, args);
      const label = await ownLabel(account, connection, args); // before anything else touches the mailbox
      const row = await processedOf(connection, messageId);
      return {
        description:
          `Apply the label AI/${oneLine(label.name, MAX_LABEL)} to the message "${oneLine(row.subject, SUBJECT_IN_DESCRIPTION) || noSubject}" ` +
          `in ${oneLine(connection.address, 254)}`,
      };
    }),

  confirm: ({ auth, input }) =>
    inTool("shiori.apply_label", async () => {
      const args = asInput(input);
      const messageId = messageIdOf(args);
      const account = await accountOf(auth);
      const connection = await connectionOf(account, args);
      const label = await ownLabel(account, connection, args); // a label that is not the caller's calls nothing
      const row = await processedOf(connection, messageId);
      const provider = await messageService.getProvider(connection.id);
      const labelId = await provider.ensureLabel(`AI/${label.name}`);
      if (!labelId) throw new Error("no label id");
      await provider.applyLabel(messageId, labelId);
      await processedMessageRepo.setCategory(connection.id, messageId, label.name);
      const alreadyThere = (row.category ?? "").trim().toLowerCase() === label.name.trim().toLowerCase();
      return {
        result: { applied: true, label: label.name },
        undoToken: encodeToken("label", {
          c: connection.id,
          m: messageId,
          l: labelId,
          p: row.category || null,
          // A message that already carried this label keeps it when the step is undone.
          r: !alreadyThere,
        }),
      };
    }),

  // Takes the label this step added off the message and puts the previous category back. For the caller's own message only.
  undo: ({ auth, undoToken }) =>
    inTool("shiori.apply_label", async () => {
      const token = decodeToken(undoToken, "label");
      const connectionId = tokenUuid(token, "c");
      const messageId = tokenText(token, "m", MAX_MESSAGE_ID);
      const labelId = tokenText(token, "l", 256);
      const previous = token.p === null ? null : tokenText(token, "p", MAX_LABEL);
      if (typeof token.r !== "boolean" || isSystemLabelId(labelId)) throw badRequest("The undo token is not valid.");
      const account = await accountOf(auth);
      const connection = await connectionRepo.findOwned(account.id, connectionId);
      if (!connection) return;
      if (!(await processedMessageRepo.findByMessage(connection.id, messageId))) return;
      if (token.r) {
        const provider = await messageService.getProvider(connection.id);
        await provider.removeLabel(messageId, labelId);
      }
      await processedMessageRepo.setCategory(connection.id, messageId, previous);
    }),
};

// ---------- archive_message ----------

export const archiveMessage: WriteTool = {
  effect: "write",

  propose: ({ auth, input }) =>
    inTool("shiori.archive_message", async () => {
      const args = asInput(input);
      const messageId = messageIdOf(args);
      const account = await accountOf(auth);
      const connection = await connectionOf(account, args);
      const row = await processedOf(connection, messageId);
      const subject = oneLine(row.subject, SUBJECT_IN_DESCRIPTION) || noSubject;
      return {
        description: row.isArchived
          ? `The message "${subject}" in ${oneLine(connection.address, 254)} is already archived; nothing will change`
          : `Archive the message "${subject}" in ${oneLine(connection.address, 254)} (it leaves the inbox; undo puts it back)`,
      };
    }),

  // The same two steps as the archive route: the mailbox and our record through messageService.archive, then the action
  // becomes noise. A message that is already archived is left alone (archiving again would overwrite the labels to restore).
  confirm: ({ auth, input }) =>
    inTool("shiori.archive_message", async () => {
      const args = asInput(input);
      const messageId = messageIdOf(args);
      const account = await accountOf(auth);
      const connection = await connectionOf(account, args);
      const row = await processedOf(connection, messageId);
      if (row.isArchived) return { result: { archived: false, alreadyArchived: true } };
      await messageService.archive(connection.id, messageId);
      await processedMessageRepo.setAction(connection.id, messageId, "noise");
      return {
        result: { archived: true },
        undoToken: encodeToken("archive", { c: connection.id, m: messageId, a: row.action, i: row.isImportant }),
      };
    }),

  // Puts the message back in the inbox and the action back to what it was (needs_action stays needs_action), and the star
  // too when archiving removed one. A message the person already unarchived by hand is left as it is.
  undo: ({ auth, undoToken }) =>
    inTool("shiori.archive_message", async () => {
      const token = decodeToken(undoToken, "archive");
      const connectionId = tokenUuid(token, "c");
      const messageId = tokenText(token, "m", MAX_MESSAGE_ID);
      const action = token.a;
      if (typeof action !== "string" || !Object.values(EmailAction).includes(action as EmailAction) || typeof token.i !== "boolean") {
        throw badRequest("The undo token is not valid.");
      }
      const account = await accountOf(auth);
      const connection = await connectionRepo.findOwned(account.id, connectionId);
      if (!connection) return;
      const row = await processedMessageRepo.findByMessage(connection.id, messageId);
      if (!row || !row.isArchived) return;
      await messageService.unarchive(connection.id, messageId);
      await processedMessageRepo.setAction(connection.id, messageId, action as EmailAction);
      if (token.i) await messageService.star(connection.id, messageId);
    }),
};
