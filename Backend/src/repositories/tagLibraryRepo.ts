import { prisma } from "../module/db";
import { isUuid } from "../types/ids";
import { workspaceOfAccount } from "./workspace";

// Suggestions are the account's own: a label name and its tags are never offered to anyone else.
export const getTopTags = async (accountId: string, keyword: string, limit = 8) => {
  if (!isUuid(accountId)) return [];
  const rows = await prisma.tagCount.findMany({
    where: { library: { accountId, keyword: keyword.toLowerCase() } },
    orderBy: { count: "desc" },
    take: limit,
    select: { tag: true },
  });
  return rows.map((r) => r.tag);
};

// Bumps usage for a keyword and each of its tags. Runs in one transaction and uses
// atomic increments, so concurrent label saves can't overwrite each other's counts.
export const updateTagLibrary = async (accountId: string, keyword: string, tags: string[]) => {
  const normalizedKeyword = keyword.toLowerCase();
  const unique = [...new Set(tags.map((t) => t.toLowerCase()))];
  const workspaceId = await workspaceOfAccount(accountId);

  await prisma.$transaction(async (tx) => {
    const library = await tx.tagLibrary.upsert({
      where: { accountId_keyword: { accountId, keyword: normalizedKeyword } },
      create: { workspaceId, accountId, keyword: normalizedKeyword },
      update: { usageCount: { increment: 1 } },
    });

    for (const tag of unique) {
      await tx.tagCount.upsert({
        where: { libraryId_tag: { libraryId: library.id, tag } },
        create: { workspaceId, libraryId: library.id, tag },
        update: { count: { increment: 1 } },
      });
    }
  });
};
