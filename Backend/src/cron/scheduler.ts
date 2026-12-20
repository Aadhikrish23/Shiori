import cron from "node-cron";
import * as connectionRepo from "../repositories/connectionRepo";
import type { Connection } from "../repositories/connectionRepo";
import * as accountRepo from "../repositories/accountRepo";
import { getEmailQueue } from "../queue/emailQueue";
import type { EmailQueue } from "../queue/emailQueue";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";

export function shouldRun(connection: Connection, now: Date = new Date()): boolean {
  if (!connection.scheduleEnabled) return false;

  const lastRun = connection.lastScheduledRunAt
    ? new Date(connection.lastScheduledRunAt)
    : null;

  // =========================
  // INTERVAL
  // =========================
  if (connection.scheduleType === "interval") {
    if (!lastRun) return true;

    const diffMinutes =
      (now.getTime() - lastRun.getTime()) / 60000;

    return diffMinutes >= connection.intervalMinutes;
  }

  // =========================
  // DAILY
  // =========================
  if (connection.scheduleType === "daily") {
    const [hour, minute] = connection.dailyTime
      .split(":")
      .map(Number);

    // ✅ Create UTC date safely (no mutation bugs)
    const scheduledUTC = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
        hour,
        minute,
        0,
        0
      )
    );

    // IST offset → subtract 5h30m
    scheduledUTC.setUTCMinutes(
      scheduledUTC.getUTCMinutes() - 330
    );

    // ✅ timezone-safe same day check
    const sameDay =
      lastRun &&
      lastRun.toISOString().slice(0, 10) ===
        now.toISOString().slice(0, 10);

    const alreadyRanToday =
      lastRun &&
      lastRun >= scheduledUTC &&
      sameDay;

    return now >= scheduledUTC && !alreadyRanToday;
  }

  return false;
}

// What one tick talks to; tests inject the queue, the clock and the list of connections.
export interface SchedulerDeps {
  queue: EmailQueue;
  now: () => Date;
  listScheduled: () => Promise<Connection[]>;
  planOf: (accountId: string) => Promise<"free" | "premium" | null>;
}

const STALE_LOCK_MS = 10 * 60 * 1000;

const defaultPlanOf: SchedulerDeps["planOf"] = async (accountId) =>
  (await accountRepo.findById(accountId))?.plan ?? null;

// One pass over the scheduled connections: at most one job per due connection.
export const runSchedulerTick = async (overrides: Partial<SchedulerDeps> = {}) => {
  const deps = {
    queue: overrides.queue ?? getEmailQueue(),
    now: overrides.now ?? (() => new Date()),
    listScheduled: overrides.listScheduled ?? connectionRepo.listScheduled,
    planOf: overrides.planOf ?? defaultPlanOf,
  };

  const connections = await deps.listScheduled();
  const plans = new Map<string, "free" | "premium" | null>();

  for (const connection of connections) {
    try {
      // A mailbox that needs a new login would only fail the job; skip it until it is reconnected.
      if (connection.status === "needs_reconnect") continue;

      const now = deps.now();

      // =========================
      // 🔥 HANDLE RUNNING STATE
      // =========================
      if (connection.isRunning) {
        if (connection.runningType === "cron") {
          const lastRun = connection.lastScheduledRunAt
            ? new Date(connection.lastScheduledRunAt)
            : null;

          // 🔥 stale cron recovery (10 min)
          if (lastRun && now.getTime() - lastRun.getTime() > STALE_LOCK_MS) {
            log().warn("resetting stale cron lock", { connectionId: connection.id });

            await connectionRepo.resetRunLock(connection.id);
          } else {
            continue;
          }
        } else {
          // bulk/manual → do nothing
          continue;
        }
      }

      if (!shouldRun(connection, now)) continue;

      const lastRun =
        connection.lastScheduledRunAt || new Date(now.getTime() - 5 * 60 * 1000);

      const traceId = `cron-traceId-${connection.id}-${now.getTime()}`;

      // =========================
      // 🔒 ATOMIC LOCK
      // =========================
      const claimed = await connectionRepo.claimCronRun(connection.id);

      if (!claimed) {
        log().info("skipped (race condition)", {
          connectionId: connection.id,
        });
        continue;
      }

      try {
        if (!plans.has(connection.accountId)) {
          plans.set(connection.accountId, await deps.planOf(connection.accountId));
        }
        const plan = plans.get(connection.accountId);

        await deps.queue.add(
          "process-user-emails",
          {
            connectionId: connection.id,
            accountId: connection.accountId,
            startTime: lastRun,
            endTime: now,
            jobType: plan === "premium" ? "premium" : "free",
            traceId,
          },
          {
            jobId: `cron-${connection.id}-${now.getTime()}`,
            priority: 1,
          },
        );
      } catch (err) {
        // Nothing was queued: give the lock back so the next tick can try again.
        await connectionRepo.resetRunLock(connection.id);
        throw err;
      }

      log().info("scheduler queued", {
        traceId,
        connectionId: connection.id,
      });

      // =========================
      // 🔥 OPTIONAL SAFETY UPDATE
      // =========================
      // (prevents duplicate if worker crashes early)
      await connectionRepo.touchScheduledRun(connection.id, now);

    } catch (err: any) {
      log().error("scheduler error", { connectionId: connection.id, ...errorFields(err) });
    }
  }
};

export const startScheduler = () =>
  cron.schedule("* * * * *", () => {
    runSchedulerTick().catch((err) => log().error("scheduler tick failed", errorFields(err)));
  });
