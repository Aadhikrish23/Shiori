import { Worker, Job } from "bullmq";
import { getRedisConnection } from "./connection";
import { EMAIL_QUEUE_NAME } from "./emailQueue";
import { processEmailsJob } from "../jobs/processEmailsJob";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";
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

  log().info("worker start", {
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

  log().info("job dispatch", {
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

    log().info("worker done", {
      traceId,
      processed: result?.processedCount,
    });

    if (result?.processedCount > 0) {
      await deps.repo.recordProcessed(connectionId, result.processedCount);
    }

    return result;
  } catch (err: any) {
    // Name and code only: the message of a mailbox or AI error can carry mail text.
    log().error("job failed", { traceId, ...errorFields(err) });
    throw err;
  } finally {
    const isCron =
      job.data.jobId?.startsWith("cron") || job.id?.startsWith("cron");

    // Releasing the run lock must never replace the job's own outcome (an UnrecoverableError has to
    // stay unrecoverable), so a database error here is only logged.
    try {
      await deps.repo.finishRun(connectionId, !!isCron);
    } catch (e) {
      log().error("finishRun failed", { traceId, connectionId, ...errorFields(e) });
    }
  }
}

// The job router: one queue, one job name.
export async function routeJob(job: Job, overrides: Partial<WorkerDeps> = {}) {
  log().info("worker received job", {
    jobId: job.id,
    jobType: job.data.jobType,
  });

  if (job.name !== "process-user-emails") return;

  let jobType = (job.data.jobType || "free").toLowerCase();

  // 🔥 Normalize (prevents mismatch bugs)
  if (!["free", "premium", "bulk"].includes(jobType)) {
    log().warn("unknown job type, defaulting to free", {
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
  log().info("workers starting");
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
  worker.on("error", (err) => log().error("worker error", errorFields(err)));

  worker.on("completed", async (job) => {
    try {
      await publishNow("job-complete", {
        accountId: job.data.accountId,
        connectionId: job.data.connectionId,
      });
      log().info("job completed", { jobId: job.id });
    } catch (error) {
      log().error("completion emit failed", errorFields(error));
    }
  });

  worker.on("failed", async (job, err) => {
    log().error("job failed", { jobId: job?.id, ...errorFields(err) });

    if (job?.data?.accountId) {
      try {
        await publishNow("job-complete", {
          accountId: job.data.accountId,
          connectionId: job.data.connectionId,
          error: true,
        });
      } catch (error) {
        log().error("failure emit failed", errorFields(error));
      }
    }
  });

  return worker;
};
