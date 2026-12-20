import { Queue, Worker } from "bullmq";
import { getRedisConnection } from "./redisConnection";
import { EMAIL_QUEUE_NAME, setEmailQueue } from "../queue/emailQueue";
import type { EmailQueue } from "../queue/emailQueue";
import { routeJob } from "../queue/worker";
import type { WorkerDeps } from "../queue/worker";
import { publish, setPublisher } from "../queue/publish";
import type { Publish } from "../queue/publish";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";

// Standalone Shiori's queue: BullMQ over Redis, behind the same EmailQueue interface the Hina build fills from the database.
// Nothing here runs at import time; the standalone server installs it at startup (installStandaloneQueue).

// Built on first use, so importing this module never opens a Redis connection.
export const createBullEmailQueue = (): EmailQueue =>
  new Queue(EMAIL_QUEUE_NAME, {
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

// Redis pub/sub publishing (the socket relay in server.ts subscribes to these channels).
export const redisPublish: Publish = async (channel, payload) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { pubClient } = require("../config/redis") as typeof import("../config/redis");
  await pubClient.publish(channel, JSON.stringify(payload));
};

export const installStandaloneQueue = (): void => {
  setEmailQueue(createBullEmailQueue());
  setPublisher(redisPublish);
};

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
    (deps.publish ?? publish)(channel, payload);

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
