import { prisma } from "../db/prisma";
import { UserId, isUuid } from "../types/ids";
import { Label } from "../generated/prisma/client";
import { updateTagLibrary } from "./tagLibraryRepo";

export type ILabelConfig = Label;

// 🔹 Get all labels (USER SCOPED)
export const getAllLabels = (userId: UserId): Promise<Label[]> =>
  prisma.label.findMany({ where: { userId } });

// 🔹 Create label
export const createLabel = async (
  userId: UserId,
  name: string,
  tags: string[],
  description: string,
): Promise<Label> => {
  const label = await prisma.label.create({
    data: {
      userId,
      name: name.toLowerCase(),
      tags: tags.map((t) => t.toLowerCase()),
      description,
    },
  });

  await updateTagLibrary(name, tags);

  return label;
};

// 🔹 Update label (null when it doesn't exist or isn't the user's)
export const updateLabel = async (
  userId: UserId,
  id: string,
  name: string,
  tags: string[],
  description: string,
): Promise<Label | null> => {
  if (!isUuid(id)) return null;

  const { count } = await prisma.label.updateMany({
    where: { id, userId },
    data: {
      name: name.toLowerCase(),
      tags: tags.map((t) => t.toLowerCase()),
      description,
    },
  });
  if (count === 0) return null;

  await updateTagLibrary(name, tags);

  return prisma.label.findFirst({ where: { id, userId } });
};

// 🔹 Delete label
export const deleteLabel = (userId: UserId, id: string) =>
  isUuid(id)
    ? prisma.label.deleteMany({ where: { id, userId } })
    : Promise.resolve({ count: 0 });
