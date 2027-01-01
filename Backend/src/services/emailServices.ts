import * as processedMessageRepo from "../repositories/processedMessageRepo";
import type { Connection } from "../repositories/connectionRepo";
import { decrypt } from "../utils/crypto";
import { getProvider } from "./messageService";
import * as messageService from "./messageService";
import { resolveOwnedConnections } from "./connectionScope";
import { MessageNotFound, ReconnectRequired } from "./providers";
import { isGoogleNotSetUp } from "./googleRedirect";
import { EmailAction, EmailType } from "../generated/prisma/enums";

// A filter value the API does not know is a client mistake, not "no filter".
export class BadFilter extends Error {}

const MAX_PAGE = 10_000;

// Every read here is over the connections the request names (all of the account's by default),
// each checked against the account first; see connectionScope.
const ids = (connections: Connection[]) => connections.map((c) => c.id);

export const getStats = async (accountId: string, connectionIds?: unknown) =>
  processedMessageRepo.getStats(ids(await resolveOwnedConnections(accountId, connectionIds)));

export const getDashboard = async (accountId: string, connectionIds?: unknown) =>
  processedMessageRepo.getDashboard(ids(await resolveOwnedConnections(accountId, connectionIds)));

const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);

const oneOf = <T extends string>(name: string, v: unknown, allowed: readonly T[]): T | undefined => {
  const given = text(v);
  if (given === undefined) {
    if (v !== undefined && v !== "") throw new BadFilter(`Unknown ${name}`);
    return undefined;
  }
  if (!allowed.includes(given as T)) throw new BadFilter(`Unknown ${name}`);
  return given as T;
};

// `options.text` is not read from the request query: only code that validated it (the search tool) passes it.
export const getEmailList = async (
  accountId: string,
  query: Record<string, unknown>,
  options: { text?: string } = {},
) => {
  const connections = await resolveOwnedConnections(accountId, query.connectionIds);

  const type = oneOf("type", query.type, Object.values(EmailType));
  const action = oneOf("action", query.action, Object.values(EmailAction));

  const page = Math.min(Math.max(parseInt(String(query.page)) || 1, 1), MAX_PAGE);
  const limit = Math.min(Math.max(parseInt(String(query.limit)) || 20, 1), 50);

  const { emails, total } = await processedMessageRepo.list(ids(connections), {
    action,
    type,
    label: text(query.label),
    text: options.text,
    isArchived: query.isArchived === "true",
    notArchived: query.inInbox === "true",
    isImportant: query.isImportant === "true",
    page,
    limit,
  });

  // An explicit field list: workspaceId and originalLabels stay on the server.
  const data = emails.map((email) => ({
    id: email.id,
    connectionId: email.connectionId,
    connection: email.connection,
    externalId: email.externalId,
    messageId: email.externalId,
    subject: email.subject,
    from: email.from,
    snippet: email.snippet ? decrypt(email.snippet) : "", // 🔐
    category: email.category,
    type: email.type,
    action: email.action,
    confidence: email.confidence,
    isArchived: email.isArchived,
    isImportant: email.isImportant,
    processedAt: email.processedAt,
    receivedAt: email.receivedAt,
  }));

  return {
    data,
    pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
  };
};

// Mailbox totals against what we processed, summed per connection. A connection that needs a
// reconnect (or whose grant is revoked while counting) cannot be asked, so it counts 0 and is listed.
export const getEmailOverview = async (accountId: string, connectionIds?: unknown) => {
  const connections = await resolveOwnedConnections(accountId, connectionIds);
  const skipped: string[] = [];

  const rows = await Promise.all(
    connections.map(async (c) => {
      const processed = await processedMessageRepo.count([c.id]);
      if (c.status === "needs_reconnect") {
        skipped.push(c.id);
        return { total: 0, processed, unprocessed: 0 };
      }
      try {
        const total = await (await getProvider(c.id)).countMessages();
        return { total, processed, unprocessed: Math.max(total - processed, 0) };
      } catch (err) {
        if (!(err instanceof ReconnectRequired) && !isGoogleNotSetUp(err)) throw err;
        skipped.push(c.id);
        return { total: 0, processed, unprocessed: 0 };
      }
    }),
  );

  const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + pick(r), 0);
  return {
    totalEmailsFetched: sum((r) => r.total),
    totalProcessed: sum((r) => r.processed),
    totalUnprocessed: sum((r) => r.unprocessed),
    skipped,
  };
};

// Archives the unarchived noise of the chosen connections, one provider call per message.
// Mailboxes that need a reconnect are left alone. A message that no longer exists at the provider is
// skipped but still marked archived here, so it stops coming back as noise to archive.
export const archiveNoiseEmails = async (accountId: string, connectionIds?: unknown) => {
  const connections = (await resolveOwnedConnections(accountId, connectionIds)).filter(
    (c) => c.status === "active",
  );

  let archived = 0;
  let skipped = 0;
  for (const c of connections) {
    const noise = await processedMessageRepo.findUnarchivedNoise([c.id]);
    if (!noise.length) continue;
    let provider;
    try {
      provider = await getProvider(c.id);
    } catch (err) {
      if (err instanceof ReconnectRequired || isGoogleNotSetUp(err)) continue;
      throw err;
    }
    for (const email of noise) {
      try {
        await messageService.archive(c.id, email.externalId, provider);
        archived++;
      } catch (err) {
        if (err instanceof MessageNotFound) {
          await processedMessageRepo.saveArchived(c.id, email.externalId, email.originalLabels);
          await processedMessageRepo.setImportant(c.id, email.externalId, false);
          skipped++;
        } else if (err instanceof ReconnectRequired) {
          break; // the grant died midway: the rest stays noise
        } else {
          throw err;
        }
      }
    }
  }
  return { archived, skipped };
};
