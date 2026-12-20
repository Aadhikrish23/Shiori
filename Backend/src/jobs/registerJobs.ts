import { UnrecoverableError } from "bullmq";
import type { JobsApi, ModuleDb } from "../module/contract";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";
import { isUuid } from "../types/ids";
import * as connectionRepo from "../repositories/connectionRepo";
import * as runJobRepo from "../repositories/runJobRepo";
import { runSchedulerTick } from "../cron/scheduler";
import { publish } from "../queue/publish";
import type { Publish } from "../queue/publish";
import { routeJob } from "../queue/worker";
import { ReconnectRequired } from "../services/providers";

// The two jobs Shiori registers on ctx.jobs: the mail run itself and the scheduler tick (which also reaps stale runs).
// Inside Hina the host's runner calls these; it retries a throwing handler 3 times, may deliver a job twice, and never
// reports an error thrown inside `forEachWorkspace` (it logs it and moves on), so the handler below captures and rethrows.
export const PROCESS_JOB = "process-user-emails";
export const TICK_JOB = "scheduler-tick";

// An active run whose heartbeat (updated_at, bumped by every progress event) is older than this lost its worker.
export const STALE_AFTER_MS = 15 * 60 * 1000;
// The host runner tries a job 3 times; the run's own attempt counter uses the same limit.
export const MAX_ATTEMPTS = 3;

export interface RegisterDeps {
  jobs: JobsApi;
  db: Pick<ModuleDb, "forEachWorkspace">;
  now(): Date;
  handle?: typeof routeJob;
  tick?: typeof runSchedulerTick;
}

// What a queued run carries: ids only. Everything else is read back from the run's row.
export interface ProcessPayload {
  jobKey: string;
  connectionId: string;
  workspaceId: string;
}

const payloadOf = (p: unknown): ProcessPayload | null => {
  const o = p as Partial<ProcessPayload> | null | undefined;
  if (typeof o?.jobKey !== "string" || !o.jobKey) return null;
  if (!isUuid(o.connectionId) || !isUuid(o.workspaceId)) return null;
  return { jobKey: o.jobKey, connectionId: o.connectionId, workspaceId: o.workspaceId };
};

// A failure in the progress write must not fail the mail run: the heartbeat is best effort.
const safely = async (what: string, ids: Record<string, unknown>, fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    log().warn(what, { ...ids, ...errorFields(err) });
  }
};

const isNeedsReconnect = (err: unknown) => err instanceof UnrecoverableError || err instanceof ReconnectRequired;

// One delivery of a run. Safe to run twice: only the delivery that claims the waiting row does the work.
export async function runProcessJob(
  p: ProcessPayload,
  d: Pick<RegisterDeps, "db" | "handle">,
): Promise<void> {
  const ids = { jobKey: p.jobKey, connectionId: p.connectionId, workspaceId: p.workspaceId };

  // The host's forEachWorkspace swallows what its callback throws, so the error is kept here and rethrown after it
  // (that is what makes the runner retry). Every other workspace is skipped: this job only touches its own.
  let failure: { error: unknown } | undefined;
  let scoped = false;
  await d.db.forEachWorkspace(async (workspaceId) => {
    if (workspaceId !== p.workspaceId) return;
    scoped = true;
    try {
      await runInScope(p, d.handle ?? routeJob);
    } catch (error) {
      failure = { error };
    }
  });
  if (failure) throw failure.error;
  if (!scoped) log().warn("run skipped: its workspace is not served here", ids);
}

// Runs inside the run's workspace. Throws only when the runner should try again.
async function runInScope(p: ProcessPayload, handle: typeof routeJob): Promise<void> {
  const ids = { jobKey: p.jobKey, connectionId: p.connectionId, workspaceId: p.workspaceId };

  // Claim first: of any number of deliveries of one key, exactly one gets the row. null = a duplicate, a run that is
  // already going or finished, one that was cancelled (deleted), or one this workspace cannot see.
  const row = await runJobRepo.claim(p.jobKey);
  if (!row) {
    log().info("run not claimed (duplicate, finished or cancelled)", ids);
    return;
  }

  let accountId: string | undefined;
  try {
    // The row and the connection must both belong to the workspace the payload names (under row-level security a
    // foreign connection is simply invisible; standalone has no such wall, so this is the check there).
    const connection = await connectionRepo.findById(p.connectionId);
    if (
      !connection ||
      connection.workspaceId !== p.workspaceId ||
      row.connectionId !== p.connectionId ||
      row.workspaceId !== p.workspaceId
    ) {
      log().warn("run failed: connection gone", ids);
      await runJobRepo.finish(p.jobKey, "failed", "connection_gone");
      return;
    }
    accountId = connection.accountId;
    const done = { accountId, connectionId: p.connectionId };

    // Progress events also keep the run's row current (the status the UI polls, and the heartbeat the reaper reads).
    const track: Publish = async (channel, payload) => {
      if (channel === "job-progress") {
        const e = payload as { stage?: unknown; fetched?: unknown; processed?: unknown };
        await safely("progress not saved", ids, () =>
          runJobRepo.progress(p.connectionId, {
            ...(typeof e.stage === "string" ? { stage: e.stage } : {}),
            ...(typeof e.fetched === "number" ? { fetched: e.fetched } : {}),
            ...(typeof e.processed === "number" ? { processed: e.processed } : {}),
          }),
        );
      }
      await publish(channel, payload);
    };

    try {
      await handle({ id: p.jobKey, name: PROCESS_JOB, data: row.payload }, { publish: track });
    } catch (err) {
      // The mailbox needs a new login: retrying cannot help.
      if (isNeedsReconnect(err)) {
        log().error("run needs reconnect", { ...ids, ...errorFields(err) });
        await connectionRepo.markNeedsReconnect(p.connectionId);
        await runJobRepo.finish(p.jobKey, "failed", "needs_reconnect");
        await announce("job-complete", { ...done, error: true });
        await tidy(p.connectionId);
        return;
      }
      throw err;
    }

    await runJobRepo.finish(p.jobKey, "completed");
    await announce("job-complete", done);
    await tidy(p.connectionId);
  } catch (err) {
    log().error("run error", { ...ids, attempts: row.attempts, ...errorFields(err) });
    if (row.attempts < MAX_ATTEMPTS) {
      // Back to waiting, then the error goes to the runner, which delivers the job again.
      await runJobRepo.requeue(p.jobKey);
      throw err;
    }
    await runJobRepo.finish(p.jobKey, "failed", "job_failed");
    await announce("job-complete", { accountId, connectionId: p.connectionId, error: true });
    await tidy(p.connectionId);
  }
}

// Events are a courtesy: a failing publisher never changes the outcome of the run.
const announce = (channel: string, payload: unknown) =>
  safely("event not published", {}, () => publish(channel, payload));

// Keeps the newest 50 finished runs of the connection, like BullMQ's removeOnComplete did.
const tidy = (connectionId: string) => safely("old runs not pruned", { connectionId }, () => runJobRepo.prune(connectionId));

// Active runs whose worker went away: back to waiting and queued once more (or failed when they have used all attempts).
// Sees only the workspace it runs in (row-level security), so it is called inside forEachWorkspace, and the connection's run
// lock is cleared in that same scope.
export async function reapStale(
  d: Pick<RegisterDeps, "jobs" | "now">,
  workspaceId?: string,
): Promise<number> {
  const stale = await runJobRepo.staleActive(new Date(d.now().getTime() - STALE_AFTER_MS));
  let reaped = 0;
  for (const run of stale) {
    if (workspaceId && run.workspaceId !== workspaceId) continue; // standalone has no row-level wall: stay in scope anyway
    const ids = { jobKey: run.jobKey, connectionId: run.connectionId, workspaceId: run.workspaceId };
    try {
      if (run.attempts >= MAX_ATTEMPTS) {
        log().error("stale run out of attempts", ids);
        await runJobRepo.finish(run.jobKey, "failed", "job_failed");
        await connectionRepo.resetRunLock(run.connectionId);
        continue;
      }
      log().warn("re-queueing a stale run", ids);
      await runJobRepo.requeue(run.jobKey);
      await connectionRepo.resetRunLock(run.connectionId);
      // It finished (or was cancelled) in the meantime: nothing to queue.
      if ((await runJobRepo.find(run.jobKey))?.state !== "waiting") continue;
      try {
        await d.jobs.enqueue(PROCESS_JOB, {
          jobKey: run.jobKey,
          connectionId: run.connectionId,
          workspaceId: run.workspaceId,
          priority: run.priority,
        });
        reaped++;
      } catch (err) {
        // Nothing will run it: do not leave a waiting run that blocks the connection.
        await runJobRepo.removeWaiting(run.jobKey);
        throw err;
      }
    } catch (err) {
      log().error("could not reap a stale run", { ...ids, ...errorFields(err) });
    }
  }
  return reaped;
}

export function registerJobs(d: RegisterDeps): void {
  d.jobs.handle(PROCESS_JOB, async (payload) => {
    const p = payloadOf(payload);
    if (!p) {
      // Retrying a malformed payload cannot help.
      log().error("run skipped: malformed payload");
      return;
    }
    await runProcessJob(p, d);
  });

  // Once a minute, in every workspace: first the stale runs, then the due connections.
  d.jobs.schedule(TICK_JOB, "* * * * *", () =>
    d.db.forEachWorkspace(async (workspaceId) => {
      await reapStale(d, workspaceId).catch((err) => log().error("reaper failed", { workspaceId, ...errorFields(err) }));
      await (d.tick ?? runSchedulerTick)({
        now: d.now,
        listScheduled: async () => (await connectionRepo.listScheduled()).filter((c) => c.workspaceId === workspaceId),
      });
    }),
  );
}
