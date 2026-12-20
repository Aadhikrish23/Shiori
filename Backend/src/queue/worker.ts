import { processEmailsJob } from "../jobs/processEmailsJob";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";
import * as connectionRepo from "../repositories/connectionRepo";
import { publish } from "./publish";
import type { Publish } from "./publish";

// The slice of a job the handler reads. A BullMQ job has this shape, and so does a run of the database-backed queue (inside
// Hina), so the handler does not depend on either library.
export interface JobLike {
  id?: string;
  name: string;
  data: any;
}

// Collaborators of the worker; tests replace them.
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
export async function handleJob(job: JobLike, overrides: Partial<WorkerDeps> = {}) {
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
      // Progress events go through the handler's publisher (the run's row also records them inside Hina).
      { publish: deps.publish },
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
export async function routeJob(job: JobLike, overrides: Partial<WorkerDeps> = {}) {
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
