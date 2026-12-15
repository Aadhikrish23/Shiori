import { prisma } from "../db/prisma";
import { Prisma } from "../generated/prisma/client";
import { EmailAction, EmailType } from "../generated/prisma/enums";
import { UserId } from "../types/ids";
import { encrypt } from "../utils/crypto";
import * as profileRepo from "./profileRepo";

// The AI service returns free text; Postgres enums reject unknown values (Mongo stored them
// silently), so anything unexpected falls back to the schema defaults.
const asType = (v: unknown): EmailType =>
  Object.values(EmailType).includes(v as EmailType) ? (v as EmailType) : "primary";
const asAction = (v: unknown): EmailAction =>
  Object.values(EmailAction).includes(v as EmailAction) ? (v as EmailAction) : "info";

// ✅ Check if already processed (per user)
export const isProcessed = async (
  userId: UserId,
  messageId: string,
): Promise<boolean> => {
  const row = await prisma.processedEmail.findUnique({
    where: { userId_messageId: { userId, messageId } },
    select: { id: true },
  });
  return !!row;
};

// ✅ Mark as processed (per user)
export const markAsProcessed = async (
  userId: UserId,
  messageId: string,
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

  await prisma.processedEmail.upsert({
    where: { userId_messageId: { userId, messageId } },
    create: { userId, messageId, ...fields },
    update: fields,
  });
};

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

export const getEmailStats = async (userId: UserId) => {
  const [totalProcessed, processedToday, lastProcessed, profile] =
    await Promise.all([
      prisma.processedEmail.count({ where: { userId } }),
      prisma.processedEmail.count({
        where: { userId, processedAt: { gte: startOfToday() } },
      }),
      prisma.processedEmail.findFirst({
        where: { userId },
        orderBy: { processedAt: "desc" },
        select: { processedAt: true },
      }),
      profileRepo.findById(userId),
    ]);

  return {
    totalProcessed,
    processedToday,
    lastProcessedAt: lastProcessed?.processedAt || null,

    lastRunAt: profile?.lastScheduledRunAt || null,
    lastManualRunAt: profile?.lastManualRunAt || null,
    lastActivityAt: profile?.lastProcessedAt || null,
    lastActivityCount: profile?.lastProcessedCount || 0,
  };
};

export const getDashboardStats = async (userId: UserId) => {
  // 🔥 LABEL COUNTS
  const grouped = await prisma.processedEmail.groupBy({
    by: ["category"],
    where: { userId },
    _count: { _all: true },
  });
  const labelStats = grouped
    .map((g) => ({ category: g.category, count: g._count._all }))
    .sort((a, b) => b.count - a.count);

  const [totalProcessed, processedToday] = await Promise.all([
    prisma.processedEmail.count({ where: { userId } }),
    prisma.processedEmail.count({
      where: { userId, processedAt: { gte: startOfToday() } },
    }),
  ]);

  return {
    totalProcessed,
    processedToday,
    labels: labelStats,
    activeLabels: labelStats.length,
  };
};

export const getProcessedEmailsWithFilters = async (
  userId: UserId,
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
  const where: Prisma.ProcessedEmailWhereInput = { userId };

  if (filters.action) where.action = asAction(filters.action);
  if (filters.type) where.type = asType(filters.type);
  if (filters.label) where.category = filters.label;
  if (filters.isImportant) where.isImportant = true;
  if (filters.isArchived) where.isArchived = true;

  const skip = (filters.page - 1) * filters.limit;

  const [emails, total] = await Promise.all([
    prisma.processedEmail.findMany({
      where,
      orderBy: { processedAt: "desc" },
      skip,
      take: filters.limit,
    }),
    prisma.processedEmail.count({ where }),
  ]);

  return { emails, total };
};

export const getProcessedCount = (userId: UserId) =>
  prisma.processedEmail.count({ where: { userId } });

// ---------- single-email updates (no-ops when the row doesn't exist, like Mongo's updateOne) ----------

export const findByMessage = (userId: UserId, messageId: string) =>
  prisma.processedEmail.findUnique({
    where: { userId_messageId: { userId, messageId } },
  });

export const setAction = (userId: UserId, messageId: string, action: EmailAction) =>
  prisma.processedEmail.updateMany({
    where: { userId, messageId },
    data: { action },
  });

export const setImportant = (userId: UserId, messageId: string, isImportant: boolean) =>
  prisma.processedEmail.updateMany({
    where: { userId, messageId },
    data: { isImportant },
  });

export const setUnarchived = (userId: UserId, messageId: string) =>
  prisma.processedEmail.updateMany({
    where: { userId, messageId },
    data: { isArchived: false },
  });

// Upserts: archiving can happen for an email that was never classified.
export const saveArchived = (
  userId: UserId,
  messageId: string,
  originalLabels: string[],
) =>
  prisma.processedEmail.upsert({
    where: { userId_messageId: { userId, messageId } },
    create: { userId, messageId, isArchived: true, originalLabels },
    update: { isArchived: true, originalLabels },
  });

export const findUnarchivedNoise = (userId: UserId) =>
  prisma.processedEmail.findMany({
    where: { userId, action: "noise", isArchived: false },
  });

export const markNoiseArchived = (userId: UserId) =>
  prisma.processedEmail.updateMany({
    where: { userId, action: "noise" },
    data: { isArchived: true, isImportant: false },
  });
