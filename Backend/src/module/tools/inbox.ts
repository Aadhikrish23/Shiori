import type { ReadTool } from "../contract";
import { EmailAction, EmailType } from "../../generated/prisma/enums";
import * as processedMessageRepo from "../../repositories/processedMessageRepo";
import { resolveOwnedConnections } from "../../services/connectionScope";
import * as emailServices from "../../services/emailServices";
import { accountOf, asInput, connectionIdsOf, inTool, optionalBoolean, optionalInteger, optionalOneOf, optionalString } from "./common";

// The two read tools over the inbox. Both look only at the caller's connections (a connection that is not theirs is a 404
// for the whole call, with no partial answer) and reuse the services the HTTP routes use.

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

// Mailbox addresses and label names are the caller's own, so nothing here comes from mail: no field is untrusted.
export const listInboxSummary: ReadTool = {
  effect: "read",
  run: ({ auth, input }) =>
    inTool("shiori.list_inbox_summary", async () => {
      const args = asInput(input);
      const account = await accountOf(auth);
      const requested = connectionIdsOf(args);
      const connections = await resolveOwnedConnections(account.id, requested);
      const [dashboard, flags] = await Promise.all([
        emailServices.getDashboard(account.id, requested),
        processedMessageRepo.countFlags(connections.map((c) => c.id)),
      ]);
      return {
        data: {
          connections: connections.map((c) => ({
            id: c.id,
            address: c.address,
            status: c.status,
            isRunning: c.isRunning,
            lastProcessedAt: iso(c.lastProcessedAt),
          })),
          totals: {
            processed: dashboard.totalProcessed,
            processedToday: dashboard.processedToday,
            needsAction: flags.needsAction,
            archived: flags.archived,
            important: flags.important,
          },
          labels: dashboard.labels.map((l) => ({ category: l.category, count: l.count })),
        },
        untrusted: [],
      };
    }),
};

const MAX_QUERY = 200;
const MAX_LABEL = 100;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 20;
const MAX_PAGE = 10_000;
// What one result row may carry of the sender's text: far more than a person writes in a subject or a snippet, far less
// than a mail can hold.
const MAX_SUBJECT = 300;
const MAX_FROM = 300;
const MAX_SNIPPET = 500;

const cut = (text: unknown, max: number): string => Array.from(String(text ?? "")).slice(0, max).join("");

// The subject, sender and snippet are text from outside (whoever wrote the mail), so they are the untrusted fields.
// Everything else in a row is ours: ids, flags, our own category, the classifier's type and action, a date.
export const searchMessages: ReadTool = {
  effect: "read",
  run: ({ auth, input }) =>
    inTool("shiori.search_messages", async () => {
      const args = asInput(input);
      const account = await accountOf(auth);
      const text = optionalString(args, "query", MAX_QUERY)?.trim() || undefined;
      const label = optionalString(args, "label", MAX_LABEL)?.trim().toLowerCase() || undefined; // label names are stored lowercase
      const action = optionalOneOf(args, "action", Object.values(EmailAction));
      const type = optionalOneOf(args, "type", Object.values(EmailType));
      const isArchived = optionalBoolean(args, "isArchived");
      const isImportant = optionalBoolean(args, "isImportant");
      const limit = optionalInteger(args, "limit", 1, MAX_LIMIT) ?? DEFAULT_LIMIT;
      const page = optionalInteger(args, "page", 1, MAX_PAGE) ?? 1;
      const connectionIds = connectionIdsOf(args);

      const list = await emailServices.getEmailList(
        account.id,
        {
          connectionIds,
          label,
          action,
          type,
          // The service reads the strings of an URL query.
          isArchived: isArchived ? "true" : undefined,
          isImportant: isImportant ? "true" : undefined,
          page,
          limit,
        },
        { text },
      );

      return {
        data: {
          // An explicit field list: no tokens, no connection object, no confidence, no workspace.
          messages: list.data.map((m) => ({
            id: m.id,
            connectionId: m.connectionId,
            externalId: m.externalId,
            subject: cut(m.subject, MAX_SUBJECT),
            from: cut(m.from, MAX_FROM),
            snippet: cut(m.snippet, MAX_SNIPPET),
            category: m.category,
            type: m.type,
            action: m.action,
            isArchived: m.isArchived,
            isImportant: m.isImportant,
            processedAt: iso(m.processedAt),
          })),
        },
        untrusted: ["messages[].subject", "messages[].from", "messages[].snippet"],
      };
    }),
};
