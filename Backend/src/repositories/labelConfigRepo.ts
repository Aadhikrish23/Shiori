import { prisma } from "../module/db";
import { isUuid } from "../types/ids";
import { Label } from "../generated/prisma/client";
import { updateTagLibrary } from "./tagLibraryRepo";
import { workspaceOfAccount } from "./workspace";

export type ILabelConfig = Label;
export type LabelWithOptOuts = Label & { optedOutConnectionIds: string[] };

// 🔹 Get all labels (ACCOUNT SCOPED), with the connections each one is switched off for
export const getAllLabels = async (accountId: string): Promise<LabelWithOptOuts[]> => {
  if (!isUuid(accountId)) return [];
  const labels = await prisma.label.findMany({
    where: { accountId },
    include: {
      connections: { where: { optedOut: true }, select: { connectionId: true } },
    },
  });
  return labels.map(({ connections, ...label }) => ({
    ...label,
    optedOutConnectionIds: connections.map((c) => c.connectionId),
  }));
};

// 🔹 Labels that apply to one connection (opted-out ones dropped); empty when it isn't the account's
export const getLabelsForConnection = async (
  accountId: string,
  connectionId: string,
): Promise<Label[]> => {
  if (!isUuid(accountId) || !isUuid(connectionId)) return [];
  const owned = await prisma.connection.findFirst({
    where: { id: connectionId, accountId },
    select: { id: true },
  });
  if (!owned) return [];
  return prisma.label.findMany({
    where: { accountId, connections: { none: { connectionId, optedOut: true } } },
  });
};

// 🔹 Switch a label off/on for one connection. False when the label or connection isn't the account's.
export const setOptOut = async (
  accountId: string,
  labelId: string,
  connectionId: string,
  optedOut: boolean,
): Promise<boolean> => {
  if (!isUuid(accountId) || !isUuid(labelId) || !isUuid(connectionId)) return false;
  const [label, connection] = await Promise.all([
    prisma.label.findFirst({ where: { id: labelId, accountId }, select: { workspaceId: true } }),
    prisma.connection.findFirst({ where: { id: connectionId, accountId }, select: { id: true } }),
  ]);
  if (!label || !connection) return false;

  await prisma.labelConnection.upsert({
    where: { labelId_connectionId: { labelId, connectionId } },
    create: { workspaceId: label.workspaceId, labelId, connectionId, optedOut },
    update: { optedOut },
  });
  return true;
};

// 🔹 One label of the account, or null (unknown, foreign and malformed ids look the same)
export const findOwnedLabel = (accountId: string, id: string): Promise<Label | null> =>
  isUuid(accountId) && isUuid(id)
    ? prisma.label.findFirst({ where: { id, accountId } })
    : Promise.resolve(null);

// 🔹 Create label
export const createLabel = async (
  accountId: string,
  name: string,
  tags: string[],
  description: string,
): Promise<Label> => {
  const workspaceId = await workspaceOfAccount(accountId);
  const label = await prisma.label.create({
    data: {
      workspaceId,
      accountId,
      name: name.toLowerCase(),
      tags: tags.map((t) => t.toLowerCase()),
      description,
    },
  });

  await updateTagLibrary(accountId, name, tags);

  return label;
};

// 🔹 Update label (null when it doesn't exist or isn't the account's)
export const updateLabel = async (
  accountId: string,
  id: string,
  name: string,
  tags: string[],
  description: string,
): Promise<Label | null> => {
  if (!isUuid(id) || !isUuid(accountId)) return null;

  const { count } = await prisma.label.updateMany({
    where: { id, accountId },
    data: {
      name: name.toLowerCase(),
      tags: tags.map((t) => t.toLowerCase()),
      description,
    },
  });
  if (count === 0) return null;

  await updateTagLibrary(accountId, name, tags);

  return prisma.label.findFirst({ where: { id, accountId } });
};

// 🔹 Delete label
export const deleteLabel = (accountId: string, id: string) =>
  isUuid(id) && isUuid(accountId)
    ? prisma.label.deleteMany({ where: { id, accountId } })
    : Promise.resolve({ count: 0 });
