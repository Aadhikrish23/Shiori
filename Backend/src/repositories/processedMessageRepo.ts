import { prisma } from "../db/prisma";
import { Prisma } from "../generated/prisma/client";
import { EmailAction, EmailType } from "../generated/prisma/enums";
import { encrypt } from "../utils/crypto";
import { isUuid } from "../types/ids";
import { validIds, workspaceOfConnection } from "./workspace";

// The AI service returns free text; Postgres enums reject unknown values (Mongo stored them
// silently), so anything unexpected falls back to the schema defaults.
const asType = (v: unknown): EmailType =>
  Object.values(EmailType).includes(v as EmailType) ? (v as EmailType) : "primary";
const asAction = (v: unknown): EmailAction =>
  Object.values(EmailAction).includes(v as EmailAction) ? (v as EmailAction) : "info";

const key = (connectionId: string, externalId: string) => ({
  connectionId_externalId: { connectionId, externalId },
});

// ✅ Check if already processed (per connection)
export const isProcessed = async (
  connectionId: string,
  externalId: string,
): Promise<boolean> => {
  if (!validIds([connectionId]).length) return false;
  const row = await prisma.processedMessage.findUnique({
    where: key(connectionId, externalId),
    select: { id: true },
  });
  return !!row;
};

// ✅ Mark as processed (per connection)
export const markAsProcessed = async (
  connectionId: string,
  externalId: string,
  data: {
    category: string;
    type: string;
    action: string;
    confidence: number;

    subject: string;
    from: string;
    snippet: string;
  },
) => {
  const confidence = Number.isFinite(Number(data.confidence))
    ? Number(data.confidence)
    : 0.7;

  const fields = {
    // 📧 metadata
    subject: data.subject,
    from: data.from,
    snippet: encrypt(data.snippet), // 🔐 encrypted

    // 🧠 AI
    category: data.category,
    type: asType(data.type),
    action: asAction(data.action),
    confidence,

    processedAt: new Date(),
  };

  const workspaceId = await workspaceOfConnection(connectionId);
  await prisma.processedMessage.upsert({
    where: key(connectionId, externalId),
    create: { workspaceId, connectionId, externalId, ...fields },
    update: fields,
  });
};

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

const latest = (...dates: (Date | null | undefined)[]) =>
  dates.reduce<Date | null>((a, b) => (b && (!a || b > a) ? b : a), null);

// Merged over the given connections. Run times come from the connections themselves:
// the newest of each, and the count of the connection with the newest activity.
export const getStats = async (connectionIds: string[]) => {
  const ids = validIds(connectionIds);
  const [totalProcessed, processedToday, lastProcessed, conns] = await Promise.all([
    prisma.processedMessage.count({ where: { connectionId: { in: ids } } }),
    prisma.processedMessage.count({
      where: { connectionId: { in: ids }, processedAt: { gte: startOfToday() } },
    }),
    prisma.processedMessage.findFirst({
      where: { connectionId: { in: ids } },
      orderBy: { processedAt: "desc" },
      select: { processedAt: true },
    }),
    prisma.connection.findMany({
      where: { id: { in: ids } },
      select: {
        lastScheduledRunAt: true,
        lastManualRunAt: true,
        lastProcessedAt: true,
        lastProcessedCount: true,
      },
    }),
  ]);

  const newest = conns.reduce<(typeof conns)[number] | null>(
    (a, c) =>
      c.lastProcessedAt && (!a || !a.lastProcessedAt || c.lastProcessedAt > a.lastProcessedAt) ? c : a,
    null,
  );

  return {
    totalProcessed,
    processedToday,
    lastProcessedAt: lastProcessed?.processedAt || null,

    lastRunAt: latest(...conns.map((c) => c.lastScheduledRunAt)),
    lastManualRunAt: latest(...conns.map((c) => c.lastManualRunAt)),
    lastActivityAt: latest(...conns.map((c) => c.lastProcessedAt)),
    lastActivityCount: newest?.lastProcessedCount || 0,
  };
};

export const getDashboard = async (connectionIds: string[]) => {
  const ids = validIds(connectionIds);
  // 🔥 LABEL COUNTS
  const grouped = await prisma.processedMessage.groupBy({
    by: ["category"],
    where: { connectionId: { in: ids } },
    _count: { _all: true },
  });
  const labelStats = grouped
    .map((g) => ({ category: g.category, count: g._count._all }))
    .sort((a, b) => b.count - a.count);

  const [totalProcessed, processedToday] = await Promise.all([
    prisma.processedMessage.count({ where: { connectionId: { in: ids } } }),
    prisma.processedMessage.count({
      where: { connectionId: { in: ids }, processedAt: { gte: startOfToday() } },
    }),
  ]);

  return {
    totalProcessed,
    processedToday,
    labels: labelStats,
    activeLabels: labelStats.length,
  };
};

export const list = async (
  connectionIds: string[],
  filters: {
    action?: string;
    type?: string;
    label?: string;
    page: number;
    limit: number;
    isImportant: boolean;
    isArchived: boolean;
  },
) => {
  const where: Prisma.ProcessedMessageWhereInput = {
    connectionId: { in: validIds(connectionIds) },
  };

  if (filters.action) where.action = asAction(filters.action);
  if (filters.type) where.type = asType(filters.type);
  if (filters.label) where.category = filters.label;
  if (filters.isImportant) where.isImportant = true;
  if (filters.isArchived) where.isArchived = true;

  const skip = (filters.page - 1) * filters.limit;

  const [emails, total] = await Promise.all([
    prisma.processedMessage.findMany({
      where,
      orderBy: { processedAt: "desc" },
      skip,
      take: filters.limit,
      include: { connection: { select: { id: true, address: true, provider: true } } },
    }),
    prisma.processedMessage.count({ where }),
  ]);

  return { emails, total };
};

export const count = (connectionIds: string[]) =>
  prisma.processedMessage.count({ where: { connectionId: { in: validIds(connectionIds) } } });

// ---------- single-message updates (no-ops when the row doesn't exist, like Mongo's updateOne) ----------

export const findByMessage = (connectionId: string, externalId: string) =>
  validIds([connectionId]).length
    ? prisma.processedMessage.findUnique({ where: key(connectionId, externalId) })
    : Promise.resolve(null);

export const setAction = (connectionId: string, externalId: string, action: EmailAction) =>
  isUuid(connectionId)
    ? prisma.processedMessage.updateMany({
        where: { connectionId, externalId },
        data: { action },
      })
    : Promise.resolve({ count: 0 });

export const setImportant = (connectionId: string, externalId: string, isImportant: boolean) =>
  isUuid(connectionId)
    ? prisma.processedMessage.updateMany({
        where: { connectionId, externalId },
        data: { isImportant },
      })
    : Promise.resolve({ count: 0 });

export const setUnarchived = (connectionId: string, externalId: string) =>
  isUuid(connectionId)
    ? prisma.processedMessage.updateMany({
        where: { connectionId, externalId },
        data: { isArchived: false },
      })
    : Promise.resolve({ count: 0 });

// Upserts: archiving can happen for an email that was never classified.
export const saveArchived = async (
  connectionId: string,
  externalId: string,
  originalLabels: string[],
) => {
  const workspaceId = await workspaceOfConnection(connectionId);
  return prisma.processedMessage.upsert({
    where: key(connectionId, externalId),
    create: { workspaceId, connectionId, externalId, isArchived: true, originalLabels },
    update: { isArchived: true, originalLabels },
  });
};

export const findUnarchivedNoise = (connectionIds: string[]) =>
  prisma.processedMessage.findMany({
    where: {
      connectionId: { in: validIds(connectionIds) },
      action: "noise",
      isArchived: false,
    },
  });

export const markNoiseArchived = (connectionIds: string[]) =>
  prisma.processedMessage.updateMany({
    where: { connectionId: { in: validIds(connectionIds) }, action: "noise" },
    data: { isArchived: true, isImportant: false },
  });
