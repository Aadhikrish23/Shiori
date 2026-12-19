import type { Connection } from "../../../services/connectionService";

/** Fixed-offset clock the backend scheduler reads a daily time in (Backend cron/scheduler.ts shouldRun): UTC+05:30. */
const SCHEDULER_OFFSET_MIN = 330;

export type NextRun =
  | { kind: "off" }
  | { kind: "running" }
  /** Due: it is picked up on the scheduler's next one-minute pass. */
  | { kind: "due" }
  | { kind: "at"; at: Date };

const MINUTE = 60_000;

/**
 * When a mailbox runs next, computed from its schedule the way the backend decides it. Approximate: the scheduler
 * checks about once a minute, and a run takes time. Interval runs are due `intervalMinutes` after the last scheduled
 * run; daily runs happen once a day at `dailyTime` (the backend reads that time on a fixed UTC+05:30 clock and does
 * not use `dailyInterval`).
 */
export const nextRun = (connection: Connection, now = new Date()): NextRun => {
  const s = connection.schedule;
  if (!s.enabled) return { kind: "off" };
  if (connection.isRunning || s.isRunning) return { kind: "running" };

  const lastRun = s.lastScheduledRunAt ? new Date(s.lastScheduledRunAt) : null;

  if (s.type === "interval") {
    if (!lastRun) return { kind: "due" };
    const at = new Date(lastRun.getTime() + s.intervalMinutes * MINUTE);
    return at.getTime() <= now.getTime() ? { kind: "due" } : { kind: "at", at };
  }

  const [hour, minute] = s.dailyTime.split(":").map(Number);
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute) - SCHEDULER_OFFSET_MIN * MINUTE);
  if (today.getTime() > now.getTime()) return { kind: "at", at: today };
  // Today's time has passed: it already ran today (next is tomorrow's) or it is overdue.
  const ranToday = !!lastRun && lastRun.getTime() >= today.getTime();
  return ranToday ? { kind: "at", at: new Date(today.getTime() + 24 * 60 * MINUTE) } : { kind: "due" };
};
