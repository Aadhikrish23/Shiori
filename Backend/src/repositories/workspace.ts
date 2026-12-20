import { prisma } from "../module/db";
import { isUuid } from "../types/ids";

// Every child row carries workspaceId, copied from its owner. These lookups are the one place
// that copy happens, so the repos never repeat them.

export class OwnerNotFound extends Error {
  constructor(what: "account" | "connection" | "label") {
    super(`${what} not found`);
    this.name = "OwnerNotFound";
  }
}

export const workspaceOfAccount = async (accountId: string): Promise<string> => {
  const row = isUuid(accountId)
    ? await prisma.account.findUnique({ where: { id: accountId }, select: { workspaceId: true } })
    : null;
  if (!row) throw new OwnerNotFound("account");
  return row.workspaceId;
};

export const workspaceOfConnection = async (connectionId: string): Promise<string> => {
  const row = isUuid(connectionId)
    ? await prisma.connection.findUnique({ where: { id: connectionId }, select: { workspaceId: true } })
    : null;
  if (!row) throw new OwnerNotFound("connection");
  return row.workspaceId;
};

// Malformed ids can never match a row and Postgres would throw on them, so drop them.
export const validIds = (ids: string[]): string[] => ids.filter(isUuid);
