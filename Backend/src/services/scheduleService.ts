import * as connectionRepo from "../repositories/connectionRepo";
import { DAILY_TIME_RE, isIntBetween } from "../repositories/connectionRepo";

// Null when the body is acceptable, else the message for a 400. Fields that are absent are fine and
// unknown fields are ignored (the repo only ever copies the whitelisted ones).
export const validateSchedule = (body: unknown): string | null => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "Invalid schedule";
  const b = body as Record<string, unknown>;
  if ("enabled" in b && typeof b.enabled !== "boolean") return "enabled must be true or false";
  if ("type" in b && b.type !== "interval" && b.type !== "daily") return "type must be interval or daily";
  if ("intervalMinutes" in b && !isIntBetween(b.intervalMinutes, 1, 10080))
    return "intervalMinutes must be a whole number from 1 to 10080";
  if ("dailyInterval" in b && !isIntBetween(b.dailyInterval, 1, 365))
    return "dailyInterval must be a whole number from 1 to 365";
  if ("dailyTime" in b && !(typeof b.dailyTime === "string" && DAILY_TIME_RE.test(b.dailyTime)))
    return "dailyTime must look like 09:30";
  return null;
};

// Both return null when the connection no longer exists (e.g. deleted between the ownership check and here).
export const saveSchedule = async (connectionId: string, updates: any): Promise<boolean> => {
  if (!(await connectionRepo.findById(connectionId))) return false;
  try {
    await connectionRepo.updateSchedule(connectionId, updates);
  } catch (e) {
    if ((e as { code?: string })?.code === "P2025") return false;
    throw e;
  }
  return true;
};

export const getSchedule = async (connectionId: string) => {
  const connection = await connectionRepo.findById(connectionId);
  return connection ? connectionRepo.toScheduleView(connection) : null;
};
