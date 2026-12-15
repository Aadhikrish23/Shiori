import { prisma } from "../db/prisma";
import { UserId, isUuid } from "../types/ids";
import { ShioriProfile, Prisma } from "../generated/prisma/client";
import { ScheduleType } from "../generated/prisma/enums";

export type Profile = ShioriProfile;

export const findById = (id: UserId) =>
  isUuid(id) ? prisma.shioriProfile.findUnique({ where: { id } }) : Promise.resolve(null);

export const findByEmail = (email: string) =>
  prisma.shioriProfile.findUnique({ where: { email } });

export const createProfile = (data: {
  email: string;
  accessToken: string;
  refreshToken: string;
}) => prisma.shioriProfile.create({ data });

export const updateTokens = (
  id: UserId,
  accessToken: string,
  refreshToken?: string,
) =>
  prisma.shioriProfile.update({
    where: { id },
    data: { accessToken, ...(refreshToken ? { refreshToken } : {}) },
  });

// updateMany never throws when the row is missing, matching Mongo's findByIdAndUpdate.
export const setCurrentJobId = (id: UserId, jobId: string | null) =>
  prisma.shioriProfile.updateMany({
    where: { id },
    data: { currentJobId: jobId },
  });

// ---------- schedule ----------

// The API keeps the nested `schedule` shape the frontend already reads.
export const toScheduleView = (p: ShioriProfile) => ({
  enabled: p.scheduleEnabled,
  type: p.scheduleType,
  intervalMinutes: p.intervalMinutes,
  dailyInterval: p.dailyInterval,
  dailyTime: p.dailyTime,
  lastScheduledRunAt: p.lastScheduledRunAt,
  lastManualRunAt: p.lastManualRunAt,
  lastProcessedAt: p.lastProcessedAt,
  lastProcessedCount: p.lastProcessedCount,
  isRunning: p.isRunning,
  runningType: p.runningType,
});

// Only these fields may be set by the client; run-state fields are server-owned.
export const scheduleUpdateData = (
  updates: any,
): Prisma.ShioriProfileUpdateInput => {
  const data: Prisma.ShioriProfileUpdateInput = {};
  if (typeof updates?.enabled === "boolean") data.scheduleEnabled = updates.enabled;
  if (updates?.type === "interval" || updates?.type === "daily")
    data.scheduleType = updates.type as ScheduleType;
  if (Number.isFinite(updates?.intervalMinutes))
    data.intervalMinutes = Math.round(updates.intervalMinutes);
  if (Number.isFinite(updates?.dailyInterval))
    data.dailyInterval = Math.round(updates.dailyInterval);
  if (typeof updates?.dailyTime === "string") data.dailyTime = updates.dailyTime;
  return data;
};

export const updateSchedule = (id: UserId, updates: any) =>
  prisma.shioriProfile.update({
    where: { id },
    data: scheduleUpdateData(updates),
  });

export const listScheduled = () =>
  prisma.shioriProfile.findMany({ where: { scheduleEnabled: true } });

// Atomic run lock: only one caller flips isRunning false -> true.
export const claimCronRun = async (id: UserId): Promise<boolean> => {
  const { count } = await prisma.shioriProfile.updateMany({
    where: { id, isRunning: false },
    data: { isRunning: true, runningType: "cron" },
  });
  return count === 1;
};

export const resetRunLock = (id: UserId) =>
  prisma.shioriProfile.updateMany({
    where: { id },
    data: { isRunning: false, runningType: null },
  });

export const touchScheduledRun = (id: UserId, at: Date) =>
  prisma.shioriProfile.updateMany({
    where: { id },
    data: { lastScheduledRunAt: at },
  });

export const recordProcessed = (id: UserId, count: number) =>
  prisma.shioriProfile.updateMany({
    where: { id },
    data: { lastProcessedAt: new Date(), lastProcessedCount: count },
  });

export const finishRun = (id: UserId, isCron: boolean) =>
  prisma.shioriProfile.updateMany({
    where: { id },
    data: {
      isRunning: false,
      ...(isCron
        ? { lastScheduledRunAt: new Date() }
        : { lastManualRunAt: new Date() }),
    },
  });
