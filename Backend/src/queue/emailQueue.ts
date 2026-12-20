import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";

// The slice of a queued job the app touches; tests hand in plain objects of this shape.
export interface QueueJob {
  id?: string;
  data: any;
  progress?: unknown;
  // Where the run has got to (set by the database-backed queue; absent from a BullMQ job). Fields are present only when known.
  detail?: { stage?: string; fetched?: number; processed?: number };
  getState(): Promise<string>;
  remove(): Promise<unknown>;
}

// The options the app passes when it adds a job: its own id and a priority (lower runs first). Other queue-specific options
// (retries, backoff) are decided by whoever builds the queue.
export interface QueueAddOptions {
  jobId?: string;
  priority?: number;
  [option: string]: unknown;
}

// The slice of the queue the app touches. Controllers and the scheduler depend on this, so a fake (or the database-backed
// queue inside Hina, or BullMQ in standalone) can stand behind it.
export interface EmailQueue {
  add(name: string, data: any, opts?: QueueAddOptions): Promise<{ id?: string }>;
  getJobs(types: string[]): Promise<QueueJob[]>;
  getJob(id: string): Promise<QueueJob | undefined | null>;
}

export const EMAIL_QUEUE_NAME = "email-processing";

// Nothing builds a queue by itself: the host (or standalone's startup) installs one with setEmailQueue.
export class QueueNotBound extends Error {
  constructor() {
    super("Shiori job queue is not bound: call setEmailQueue() first");
    this.name = "QueueNotBound";
  }
}

let queue: EmailQueue | undefined;

export const getEmailQueue = (): EmailQueue => {
  if (!queue) throw new QueueNotBound();
  return queue;
};

// Installs the queue (or a fake in tests); null unbinds it.
export const setEmailQueue = (q: EmailQueue | null) => {
  queue = q ?? undefined;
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
  q?: EmailQueue,
): Promise<number> => {
  let removed = 0;
  try {
    const queue = q ?? getEmailQueue();
    const jobs = await queue.getJobs(PENDING_STATES);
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
    // No queue installed yet: nothing can be queued, so there is nothing to clear.
    if (e instanceof QueueNotBound) return removed;
    log().error("could not clear queued jobs", { connectionId, ...errorFields(e) });
  }
  return removed;
};
