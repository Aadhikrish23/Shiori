import * as processedMessageRepo from "../repositories/processedMessageRepo";
import type { Connection } from "../repositories/connectionRepo";
import { decrypt } from "../utils/crypto";
import { getProvider } from "./messageService";
import * as messageService from "./messageService";
import { resolveOwnedConnections } from "./connectionScope";
import { ReconnectRequired } from "./providers";

// Every read here is over the connections the request names (all of the account's by default),
// each checked against the account first; see connectionScope.
const ids = (connections: Connection[]) => connections.map((c) => c.id);

export const getStats = async (accountId: string, connectionIds?: unknown) =>
  processedMessageRepo.getStats(ids(await resolveOwnedConnections(accountId, connectionIds)));

export const getDashboard = async (accountId: string, connectionIds?: unknown) =>
  processedMessageRepo.getDashboard(ids(await resolveOwnedConnections(accountId, connectionIds)));

const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);

export const getEmailList = async (accountId: string, query: Record<string, unknown>) => {
  const connections = await resolveOwnedConnections(accountId, query.connectionIds);

  const page = Math.max(parseInt(String(query.page)) || 1, 1);
  const limit = Math.min(Math.max(parseInt(String(query.limit)) || 20, 1), 50);

  const { emails, total } = await processedMessageRepo.list(ids(connections), {
    action: text(query.action),
    type: text(query.type),
    label: text(query.label),
    isArchived: query.isArchived === "true",
    isImportant: query.isImportant === "true",
    page,
    limit,
  });

  // 🔐 decrypt snippet
  const data = emails.map((email) => ({
    ...email,
    snippet: email.snippet ? decrypt(email.snippet) : "",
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
        if (!(err instanceof ReconnectRequired)) throw err;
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
// Mailboxes that need a reconnect are left alone.
export const archiveNoiseEmails = async (accountId: string, connectionIds?: unknown) => {
  const connections = (await resolveOwnedConnections(accountId, connectionIds)).filter(
    (c) => c.status === "active",
  );

  let archived = 0;
  for (const c of connections) {
    const noise = await processedMessageRepo.findUnarchivedNoise([c.id]);
    if (!noise.length) continue;
    let provider;
    try {
      provider = await getProvider(c.id);
    } catch (err) {
      if (err instanceof ReconnectRequired) continue;
      throw err;
    }
    for (const email of noise) {
      try {
        await messageService.archive(c.id, email.externalId, provider);
      } catch (err) {
        if (err instanceof ReconnectRequired) break; // the grant died midway: the rest stays noise
        throw err;
      }
      archived++;
    }
  }
  return archived;
};
