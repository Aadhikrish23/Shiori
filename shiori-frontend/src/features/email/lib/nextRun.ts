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
 * When a mailbox runs next, computed from its schedule exactly the way the backend decides it (Backend cron/scheduler.ts,
 * shouldRun). Approximate only in that the scheduler checks about once a minute and a run takes time. Interval runs are due
 * `intervalMinutes` after the last scheduled run. Daily runs: the slot is `dailyTime` read on a UTC+05:30 clock but placed on
 * the UTC date of "now" (the backend builds it from getUTCFullYear/Month/Date, so a time before 05:30 lands on the previous UTC
 * evening), and it counts as already run only when the last run is at or after the slot AND on the same UTC date as now.
 * Consequences, all mirrored here because the backend really does them: a daily time before 05:30 has its slot on the
 * previous UTC evening, so until it has run on a UTC date it is due for the WHOLE of that UTC day, and once it has run the
 * next run is the next UTC midnight (the first tick whose date differs from the last run's), not the slot 24 h later. For a
 * time from 05:30 on the next run is simply the slot 24 h later. So the next run after a run is
 * max(slot + 24 h, the next UTC midnight). `dailyInterval` is not used by the backend.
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
  // The slot has passed: it already ran or it is due now. The backend's own "ran today" test.
  const sameUtcDay = !!lastRun && lastRun.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
  const ranToday = !!lastRun && lastRun.getTime() >= today.getTime() && sameUtcDay;
  if (!ranToday) return { kind: "due" };
  // Next real run: tomorrow's slot, but never before the date changes (a slot on the previous UTC evening is already
  // behind us, and "same day" only stops being true at the next UTC midnight).
  const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return { kind: "at", at: new Date(Math.max(today.getTime() + 24 * 60 * MINUTE, nextMidnight)) };
};
