import { prisma } from "../db/prisma";
import type { ReplyDraft } from "../generated/prisma/client";
import { isUuid } from "../types/ids";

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
