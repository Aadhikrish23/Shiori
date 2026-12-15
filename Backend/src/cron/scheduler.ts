import cron from "node-cron";
import * as profileRepo from "../repositories/profileRepo";
import type { Profile } from "../repositories/profileRepo";
import { emailQueue } from "../queue/emailQueue";

function shouldRun(user: Profile): boolean {
  if (!user.scheduleEnabled) return false;

  const now = new Date();
  const lastRun = user.lastScheduledRunAt
    ? new Date(user.lastScheduledRunAt)
    : null;

  // =========================
  // INTERVAL
  // =========================
  if (user.scheduleType === "interval") {
    if (!lastRun) return true;

    const diffMinutes =
      (now.getTime() - lastRun.getTime()) / 60000;

    return diffMinutes >= user.intervalMinutes;
  }

  // =========================
  // DAILY
  // =========================
  if (user.scheduleType === "daily") {
    const [hour, minute] = user.dailyTime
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

    console.log("🧠 DAILY FINAL", {
      now: now.toISOString(),
      scheduledUTC: scheduledUTC.toISOString(),
      lastRun: lastRun?.toISOString(),
      alreadyRanToday,
    });

    return now >= scheduledUTC && !alreadyRanToday;
  }

  return false;
}

export const startScheduler = () => {
  cron.schedule("* * * * *", async () => {
    console.log("⏱️ Scheduler tick", {
      time: new Date(),
    });

    const users = await profileRepo.listScheduled();

    for (const user of users) {
      try {
        // =========================
        // 🔥 HANDLE RUNNING STATE
        // =========================
        if (user.isRunning) {
          if (user.runningType === "cron") {
            const lastRun = user.lastScheduledRunAt
              ? new Date(user.lastScheduledRunAt)
              : null;

            const now = new Date();

            // 🔥 stale cron recovery (10 min)
            if (
              lastRun &&
              now.getTime() - lastRun.getTime() >
                10 * 60 * 1000
            ) {
              console.log(
                "⚠️ RESETTING STALE CRON LOCK",
                user.id
              );

              await profileRepo.resetRunLock(user.id);
            } else {
              continue;
            }
          } else {
            // bulk/manual → do nothing
            continue;
          }
        }

        if (!shouldRun(user)) continue;

        const now = new Date();
        const lastRun = user.lastScheduledRunAt ||
          new Date(now.getTime() - 5 * 60 * 1000);

        const traceId = `cron-traceId-${user.id}-${Date.now()}`;

        console.log("📅 SCHEDULER TRIGGER", {
          traceId,
          userId: user.id,
          email: user.email,
          lastRun,
          now,
        });

        // =========================
        // 🔒 ATOMIC LOCK
        // =========================
        const claimed = await profileRepo.claimCronRun(user.id);

        if (!claimed) {
          console.log("⛔ SKIPPED (race condition)", {
            userId: user.id,
          });
          continue;
        }

        await emailQueue.add(
          "process-user-emails",
          {
            userId: user.id,
            startTime: lastRun,
            endTime: now,
            jobType:
              user.plan === "premium" ? "premium" : "free",
            traceId,
          },
          {
            jobId: `cron-${user.id}-${Date.now()}`,
            priority: 1,
          }
        );

        console.log("📤 SCHEDULER QUEUED", {
          traceId,
          userId: user.id,
        });

        // =========================
        // 🔥 OPTIONAL SAFETY UPDATE
        // =========================
        // (prevents duplicate if worker crashes early)
        await profileRepo.touchScheduledRun(user.id, now);

      } catch (err: any) {
        console.error("❌ Scheduler error", {
          error: err.message,
        });
      }
    }
  });
};