import { JobsOptions, Queue } from "bullmq";
import { getRedisConnection } from "./connection";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";

export const EMAIL_QUEUE_NAME = "email-processing";

// The slice of a BullMQ job the app touches; tests hand in plain objects of this shape.
export interface QueueJob {
  id?: string;
  data: any;
  progress?: unknown;
  getState(): Promise<string>;
  remove(): Promise<unknown>;
}

// The slice of the BullMQ queue the app touches. Controllers and the scheduler depend on this,
// so a fake can replace the real queue in tests.
export interface EmailQueue {
  add(name: string, data: any, opts?: JobsOptions): Promise<{ id?: string }>;
  getJobs(types: string[]): Promise<QueueJob[]>;
  getJob(id: string): Promise<QueueJob | undefined | null>;
}

let queue: EmailQueue | undefined;

// Built on first use (not at import), so importing this module never touches Redis.
export const getEmailQueue = (): EmailQueue => {
  if (!queue) {
    queue = new Queue(EMAIL_QUEUE_NAME, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 3, // retry failed jobs
        backoff: {
          type: "exponential",
          delay: 5000, // 5 sec → 10 sec → 20 sec
        },
        removeOnComplete: 50,
        removeOnFail: false,
      },
    }) as unknown as EmailQueue;
  }
  return queue;
};

// Test seam: inject a fake queue, or pass null to go back to the real one.
export const setEmailQueue = (fake: EmailQueue | null) => {
  queue = fake ?? undefined;
};

// Jobs that have not started. (A job with a priority sits in "prioritized", not "waiting".)
const PENDING_STATES = ["waiting", "prioritized", "delayed", "paused"];
// Jobs that count as "still going" for the one-bulk-job-per-connection rule ("delayed" is a job waiting
// out its retry backoff).
export const LIVE_STATES = ["active", "waiting", "prioritized", "delayed", "paused"];

// Removes the queued (not yet running) jobs of a connection; returns how many. Active jobs are left to
// finish: they exit cleanly once they find the connection gone. Never throws.
export const removeQueuedJobsFor = async (
  connectionId: string,
  q: EmailQueue = getEmailQueue(),
): Promise<number> => {
  let removed = 0;
  try {
    const jobs = await q.getJobs(PENDING_STATES);
    for (const job of jobs) {
      if (job?.data?.connectionId !== connectionId) continue;
      try {
        await job.remove();
        removed++;
      } catch {
        // It started (or finished) between the listing and the removal; nothing to undo.
      }
    }
  } catch (e) {
    log().error("could not clear queued jobs", { connectionId, ...errorFields(e) });
  }
  return removed;
};
