import { prisma } from "../module/db";
import type { ReplyDraft } from "../generated/prisma/client";
import { isUuid } from "../types/ids";
import { OwnerNotFound, workspaceOfConnection } from "./workspace";

export type { ReplyDraft };

// One row per (connection, message): which draft holds the person's reply. Ids and a link only.
// A malformed connection id is "no row", like everywhere else.

const key = (connectionId: string, externalId: string) => ({
  connectionId_externalId: { connectionId, externalId },
});

export const find = (connectionId: string, externalId: string): Promise<ReplyDraft | null> =>
  isUuid(connectionId)
    ? prisma.replyDraft.findUnique({ where: key(connectionId, externalId) })
    : Promise.resolve(null);

const isUniqueViolation = (e: unknown) =>
  (e as { code?: string })?.code === "P2002" || /Unique constraint/i.test((e as Error)?.message ?? "");

// Creates the row, or points it at the draft that was just saved. If another instance of the app creates the
// same row between our read and our write, the unique index refuses ours: the row is updated instead.
export async function save(
  workspaceId: string,
  connectionId: string,
  externalId: string,
  draft: { providerDraftId: string; openUrl: string | null },
): Promise<ReplyDraft> {
  const data = { providerDraftId: draft.providerDraftId, openUrl: draft.openUrl };
  // The foreign key to the connection is checked without row-level security, so the caller's workspace id alone would let a
  // row of one workspace point at another's connection: the connection must be visible here and carry this workspace id.
  if ((await workspaceOfConnection(connectionId)) !== workspaceId) throw new OwnerNotFound("connection");
  const upsert = () =>
    prisma.replyDraft.upsert({
      where: key(connectionId, externalId),
      create: { workspaceId, connectionId, externalId, ...data },
      update: { ...data, updatedAt: new Date() },
    });
  try {
    return await upsert();
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    return prisma.replyDraft.update({
      where: key(connectionId, externalId),
      data: { ...data, updatedAt: new Date() },
    });
  }
}

// Forgets the row that points at `providerDraftId` for this message (and only that draft). Zero rows when the row is
// gone, points at another draft, or belongs to another workspace.
export const remove = (connectionId: string, externalId: string, providerDraftId: string) =>
  isUuid(connectionId)
    ? prisma.replyDraft.deleteMany({ where: { connectionId, externalId, providerDraftId } })
    : Promise.resolve({ count: 0 });
