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
 * evening), and it counts as already run only when the last run is at or after the slot AND on the same UTC date as now. That
 * makes a daily time such as 03:00 that has not run "due now" from 18:30 to 24:00 UTC, and the UI says so because the backend
 * really runs it then. `dailyInterval` is not used by the backend.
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
  // The slot has passed: it already ran (next is tomorrow's slot) or it is due now. The backend's own "ran today" test.
  const sameUtcDay = !!lastRun && lastRun.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
  const ranToday = !!lastRun && lastRun.getTime() >= today.getTime() && sameUtcDay;
  return ranToday ? { kind: "at", at: new Date(today.getTime() + 24 * 60 * MINUTE) } : { kind: "due" };
};
