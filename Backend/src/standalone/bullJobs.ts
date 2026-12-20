import IORedis from "ioredis";
import cron from "node-cron";
import { Queue, UnrecoverableError, Worker } from "bullmq";
import type { JobsApi, Logger } from "../module/contract";
import { EMAIL_QUEUE_NAME } from "../queue/emailQueue";
import { errorFields } from "../utils/logFields";

// Standalone's ctx.jobs: BullMQ over Redis for queued jobs, node-cron for schedules. Inside Hina the host's own runner stands
// behind the same JobsApi. Nothing here connects at import time; the connection, the queue and the worker are made on first
// use / on start().
//
// The queue only triggers execution. The status the UI polls lives in the run_jobs table (jobs/registerJobs.ts claims,
// heartbeats and finishes each run and re-throws when it should be tried again), so BullMQ's attempts and backoff are
// the retry that handler relies on.

export const CONCURRENCY = 3;
export const ATTEMPTS = 3;
export const BACKOFF_MS = 5000; // 5 s -> 10 s -> 20 s

type Handler = (payload: unknown) => Promise<void>;

// The slice of BullMQ the runner touches, so a test can stand a fake behind it.
export interface BullQueueLike {
  add(name: string, data: unknown, opts: Record<string, unknown>): Promise<unknown>;
  getJob(id: string): Promise<{ getState(): Promise<string>; remove(): Promise<unknown> } | undefined | null>;
  close(): Promise<void>;
}
export interface BullWorkerLike {
  on(event: string, listener: (...args: any[]) => void): unknown;
  close(): Promise<void>;
}
type Processor = (job: { name: string; id?: string; data: unknown }) => Promise<void>;

export interface BullJobsDeps {
  redisUrl: string;
  logger: Logger;
  makeConnection?: () => IORedis;
  makeQueue?: (connection: IORedis) => BullQueueLike;
  makeWorker?: (processor: Processor, connection: IORedis) => BullWorkerLike;
  schedule?: typeof cron.schedule;
}

export interface StandaloneJobs extends JobsApi {
  /** Starts the worker and the schedules (after the server is listening). */
  start(): void;
  /** Stops the schedules, lets the worker finish what it is running and closes the queue and the connection. */
  close(): Promise<void>;
}

export function createBullJobs(deps: BullJobsDeps): StandaloneJobs {
  const { logger } = deps;
  const handlers = new Map<string, Handler>();
  const schedules: { name: string; expression: string; fn: () => Promise<void> }[] = [];
  const tasks: { stop(): unknown }[] = [];
  let connection: IORedis | undefined;
  let queue: BullQueueLike | undefined;
  let worker: BullWorkerLike | undefined;
  let closed = false;

  // maxRetriesPerRequest: null is required by BullMQ's worker.
  const getConnection = () =>
    (connection ??= (() => {
      const c = deps.makeConnection ? deps.makeConnection() : new IORedis(deps.redisUrl, { maxRetriesPerRequest: null });
      c.on("connect", () => logger.info("bullmq redis connected"));
      c.on("error", (err) => logger.error("bullmq redis error", errorFields(err)));
      return c;
    })());

  const getQueue = () =>
    (queue ??= deps.makeQueue
      ? deps.makeQueue(getConnection())
      : (new Queue(EMAIL_QUEUE_NAME, { connection: getConnection() }) as unknown as BullQueueLike));

  // One worker for every job name: it hands the payload to the handler registered under the job's name.
  const route: Processor = async (job) => {
    const handler = handlers.get(job.name);
    // Nothing would ever run it, so do not retry it.
    if (!handler) throw new UnrecoverableError(`no job handler "${job.name}"`);
    await handler(job.data);
  };

  return {
    handle(name, handler) {
      handlers.set(name, handler);
    },

    schedule(name, expression, fn) {
      // Validated now so a bad expression fails at startup; the timer itself starts in start().
      if (!cron.validate(expression)) throw new Error(`bad cron expression for "${name}"`);
      schedules.push({ name, expression, fn });
    },

    async enqueue(name, payload) {
      const p = payload as { jobKey?: unknown; priority?: unknown } | null;
      const jobId = typeof p?.jobKey === "string" && p.jobKey ? p.jobKey : undefined;
      const q = getQueue();
      // BullMQ ignores an add whose id it already holds, in any state. A finished job of that id is history (the run row is the
      // truth), and the reaper delivers the same run again on purpose, so the finished copy goes first. A job that is still
      // waiting or running stays: that add is the duplicate it should be.
      if (jobId) {
        const old = await q.getJob(jobId);
        if (old) {
          const state = await old.getState();
          if (state === "completed" || state === "failed") await old.remove().catch(() => {});
        }
      }
      await q.add(name, payload, {
        ...(jobId ? { jobId } : {}),
        ...(typeof p?.priority === "number" && p.priority > 0 ? { priority: p.priority } : {}),
        attempts: ATTEMPTS,
        backoff: { type: "exponential", delay: BACKOFF_MS },
        removeOnComplete: 50,
        removeOnFail: false,
      });
    },

    start() {
      if (closed || worker) return;
      logger.info("workers starting");
      worker = deps.makeWorker
        ? deps.makeWorker(route, getConnection())
        : (new Worker(EMAIL_QUEUE_NAME, (job) => route(job), { connection: getConnection(), concurrency: CONCURRENCY }) as unknown as BullWorkerLike);
      worker.on("error", (err) => logger.error("worker error", errorFields(err)));
      worker.on("completed", (job: { id?: string }) => logger.info("job completed", { jobId: job?.id }));
      worker.on("failed", (job: { id?: string } | undefined, err: unknown) => logger.error("job failed", { jobId: job?.id, ...errorFields(err) }));

      const schedule = deps.schedule ?? cron.schedule;
      for (const s of schedules) {
        tasks.push(schedule(s.expression, () => void s.fn().catch((err) => logger.error(`${s.name} failed`, errorFields(err)))));
      }
    },

    async close() {
      closed = true;
      for (const t of tasks.splice(0)) t.stop();
      const w = worker;
      worker = undefined;
      if (w) await w.close().catch(() => {});
      const q = queue;
      queue = undefined;
      if (q) await q.close().catch(() => {});
      const c = connection;
      connection = undefined;
      if (c) await c.quit().catch(() => {});
    },
  };
}
