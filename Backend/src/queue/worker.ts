import { Worker, Job } from "bullmq";
import { getRedisConnection } from "./connection";
import { EMAIL_QUEUE_NAME } from "./emailQueue";
import { processEmailsJob } from "../jobs/processEmailsJob";
import * as connectionRepo from "../repositories/connectionRepo";
import { publish } from "./publish";
import type { Publish } from "./publish";

// Collaborators of the worker; tests replace them. Nothing here touches Redis until `startWorker` runs.
export interface WorkerDeps {
  process: typeof processEmailsJob;
  repo: Pick<typeof connectionRepo, "recordProcessed" | "finishRun">;
  publish: Publish;
}

const defaultDeps: WorkerDeps = {
  process: processEmailsJob,
  repo: connectionRepo,
  publish: (channel, payload) => publish(channel, payload),
};

// ==============================
// 🧠 SHARED HANDLER
// ==============================
export async function handleJob(job: Job, overrides: Partial<WorkerDeps> = {}) {
  const deps: WorkerDeps = { ...defaultDeps, ...overrides };
  const { connectionId, accountId, startTime, endTime, includeProcessed, jobType } = job.data;
  const traceId = job.data.traceId || `trace-${job.id}`;

  console.log("⚙️ WORKER START", {
    traceId,
    jobId: job.id,
    connectionId,
    jobType,
  });

  const now = new Date();
  const safeEndTime = endTime ? new Date(endTime) : now;

  let safeStartTime: Date;

  if (startTime) {
    safeStartTime = new Date(startTime);
  } else if (jobType === "bulk") {
    safeStartTime = new Date();
    safeStartTime.setFullYear(safeStartTime.getFullYear() - 1);
  } else {
    safeStartTime = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  }

  console.log("🚀 JOB DISPATCH", {
    traceId,
    startTime: safeStartTime,
    endTime: safeEndTime,
    includeProcessed,
  });

  try {
    const result = await deps.process(
      {
        connectionId,
        accountId,
        startTime: safeStartTime,
        endTime: safeEndTime,
        includeProcessed,
        traceId,
      },
      job,
    );

    console.log("✅ WORKER DONE", {
      traceId,
      processed: result?.processedCount,
    });

    if (result?.processedCount > 0) {
      await deps.repo.recordProcessed(connectionId, result.processedCount);
    }

    return result;
  } catch (err: any) {
    console.error("❌ JOB FAILED", {
      traceId,
      error: err.message,
    });
    throw err;
  } finally {
    const isCron =
      job.data.jobId?.startsWith("cron") || job.id?.startsWith("cron");

    // Releasing the run lock must never replace the job's own outcome (an UnrecoverableError has to
    // stay unrecoverable), so a database error here is only logged.
    try {
      await deps.repo.finishRun(connectionId, !!isCron);
    } catch (e) {
      console.error("❌ finishRun failed", {
        traceId,
        connectionId,
        error: (e as { code?: string; name?: string })?.code ?? (e as Error)?.name,
      });
    }
  }
}

// The job router: one queue, one job name.
export async function routeJob(job: Job, overrides: Partial<WorkerDeps> = {}) {
  console.log("👀 WORKER RECEIVED JOB", {
    jobId: job.id,
    jobType: job.data.jobType,
  });

  if (job.name !== "process-user-emails") return;

  let jobType = (job.data.jobType || "free").toLowerCase();

  // 🔥 Normalize (prevents mismatch bugs)
  if (!["free", "premium", "bulk"].includes(jobType)) {
    console.log("⚠️ UNKNOWN JOB TYPE → defaulting to free", {
      jobId: job.id,
      received: job.data.jobType,
    });
    jobType = "free";
  }

  // premium and bulk get their priority from the queue; the handling is the same
  return await handleJob(job, overrides);
}

// ==============================
// 🚀 START (called from server.ts only)
// ==============================
export const startWorker = (overrides: Partial<WorkerDeps> & { connection?: any } = {}) => {
  console.log("🔥 Workers starting...");
  const { connection, ...deps } = overrides;
  const worker = new Worker(EMAIL_QUEUE_NAME, (job) => routeJob(job, deps), {
    connection: connection ?? getRedisConnection(),
    concurrency: 3, // adjust as needed
  });

  const publishNow: Publish = (channel, payload) =>
    (deps.publish ?? defaultDeps.publish)(channel, payload);

  // ==============================
  // 🔥 EVENTS
  // ==============================
  worker.on("error", (err) => console.error("❌ Worker error:", err.message));

  worker.on("completed", async (job) => {
    try {
      await publishNow("job-complete", {
        accountId: job.data.accountId,
        connectionId: job.data.connectionId,
      });
      console.log("🎉 JOB COMPLETED", { jobId: job.id });
    } catch (error) {
      console.error("❌ Completion emit failed:", error);
    }
  });

  worker.on("failed", async (job, err) => {
    console.error("❌ Job failed:", err.message);

    if (job?.data?.accountId) {
      try {
        await publishNow("job-complete", {
          accountId: job.data.accountId,
          connectionId: job.data.connectionId,
          error: true,
        });
      } catch (error) {
        console.error("❌ Failure emit failed:", error);
      }
    }
  });

  return worker;
};
