import cron from "node-cron";
import { runSchedulerTick } from "../cron/scheduler";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";

// Standalone's once-a-minute trigger for the scheduler tick (placeholder: B8 moves standalone onto its own job runner,
// as the Hina build already is through registerJobs). Inside Hina the host's ctx.jobs.schedule does this job.
export const startScheduler = () =>
  cron.schedule("* * * * *", () => {
    runSchedulerTick().catch((err) => log().error("scheduler tick failed", errorFields(err)));
  });
