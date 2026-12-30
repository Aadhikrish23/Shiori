import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UnrecoverableError } from "bullmq";
import { prisma } from "../db/prisma";
import * as connectionRepo from "../repositories/connectionRepo";
import * as runJobRepo from "../repositories/runJobRepo";
import { QueueNotBound, getEmailQueue, removeQueuedJobsFor, setEmailQueue } from "../queue/emailQueue";
import { RunJobsQueue } from "../queue/runJobsQueue";
import { setPublisher } from "../queue/publish";
import { routeJob } from "../queue/worker";
import { runSchedulerTick } from "../cron/scheduler";
import { PROCESS_JOB, STALE_AFTER_MS, STALE_WAITING_MS, TICK_JOB, inFlightCount, reapStale, registerJobs, runProcessJob } from "../jobs/registerJobs";
import type { Timers } from "../jobs/registerJobs";
import type { JobsApi, ModuleDb } from "../module/contract";
import { cleanupAccounts, makeAccount, makeConnection, newRun } from "./helpers/fakes";
import { fakeJobs } from "./helpers/ctx";
import { createScratch, failInCiWithoutRls, rlsAvailable, rlsSkipReason, type Scratch } from "./helpers/rls";

// The job handler, the scheduler tick and the stale-run reaper, as the Hina host's job runner drives them
// (E:\Hina\apps\host\src\jobs.ts and db.ts): forEachWorkspace swallows what its callback throws, scheduled jobs run
// outside any request, a failed job is retried (3 attempts) and a job may be delivered twice.
const run = newRun("rg");
const accounts: string[] = [];
const rlsSkip = rlsAvailable() ? false : rlsSkipReason;
if (rlsSkip) console.log(`# registerJobs rls tests skipped: ${rlsSkip}`);
failInCiWithoutRls("registerJobs");

let s: Scratch | undefined;
before(async () => {
  if (!rlsSkip) s = await createScratch();
});
after(async () => {
  setEmailQueue(null);
  setPublisher(null);
  if (s) await s.dispose();
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

// What was published process-wide.
let events: { channel: string; payload: any }[] = [];
afterEach(() => {
  events = [];
});
const capture = () => setPublisher(async (channel, payload) => void events.push({ channel, payload }));

const yes = async () => true;

type Enqueued = { name: string; payload: any };
const dispatcher = () => {
  const calls: Enqueued[] = [];
  return { calls, queue: new RunJobsQueue({ enqueue: async (name, payload) => void calls.push({ name, payload }) }) };
};

// The host's forEachWorkspace over the given workspaces: one after another, errors swallowed (logged by the host).
const hostDb = (workspaces: string[], scoped?: <T>(ws: string, fn: () => Promise<T>) => Promise<T>): Pick<ModuleDb, "forEachWorkspace"> => ({
  forEachWorkspace: async (fn) => {
    for (const ws of workspaces) {
      try {
        await (scoped ? scoped(ws, () => fn(ws)) : fn(ws));
      } catch {
        /* the host logs it and goes on */
      }
    }
  },
});

let n = 0;
const fresh = async () => {
  const account = await makeAccount();
  accounts.push(account.id);
  const conn = await makeConnection(account.id, `${run}-${n++}@x.test`);
  return { account, conn };
};

const dataFor = (connectionId: string, accountId: string) => ({ connectionId, accountId, jobType: "free", traceId: `t-${connectionId}` });

// A queued run plus the payload the host would deliver.
const queued = async (queue: RunJobsQueue, connectionId: string, accountId: string, workspaceId: string, jobKey = `manual-${randomUUID()}`) => {
  await queue.add(PROCESS_JOB, dataFor(connectionId, accountId), { jobId: jobKey });
  return { jobKey, connectionId, workspaceId };
};

const stateOf = async (jobKey: string) => (await runJobRepo.find(jobKey))!;

const okHandle = (calls: string[] = []): typeof routeJob => async (job) => {
  calls.push(job.id!);
  return undefined;
};

// ---------------------------------------------------------------- handler

test("handler: a payload for workspace A is ignored when scoped to B", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  const calls: string[] = [];
  await runProcessJob(p, { connected: yes, db: hostDb([randomUUID()]), handle: okHandle(calls) });
  assert.deepEqual(calls, []);
  assert.equal((await stateOf(p.jobKey)).state, "waiting");
  assert.equal((await stateOf(p.jobKey)).attempts, 0);
});

test("handler: a run whose connection belongs to another workspace is failed connection_gone, nothing processed", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  // The run says workspace A, the connection it points at says B.
  await prisma.connection.update({ where: { id: conn.id }, data: { workspaceId: randomUUID() } });
  const calls: string[] = [];
  await runProcessJob(p, { connected: yes, db: hostDb([conn.workspaceId]), handle: okHandle(calls) });
  assert.deepEqual(calls, []);
  const row = await stateOf(p.jobKey);
  assert.equal(row.state, "failed");
  assert.equal(row.errorCode, "connection_gone");
});

test("handler: two concurrent deliveries of one jobKey process once", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  const calls: string[] = [];
  const slow: typeof routeJob = async (job) => {
    calls.push(job.id!);
    await new Promise((r) => setTimeout(r, 50));
    return undefined;
  };
  const d = { connected: yes, db: hostDb([conn.workspaceId]), handle: slow };
  await Promise.all([runProcessJob(p, d), runProcessJob(p, d)]);
  assert.equal(calls.length, 1);
  assert.equal((await stateOf(p.jobKey)).state, "completed");
  // A late third delivery of a finished run does nothing either.
  await runProcessJob(p, d);
  assert.equal(calls.length, 1);
});

test("handler: an error inside forEachWorkspace's callback is re-thrown to the runner", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  const boom: typeof routeJob = async () => {
    throw new Error("boom");
  };
  // hostDb swallows, exactly like the host's forEachWorkspace.
  await assert.rejects(runProcessJob(p, { connected: yes, db: hostDb([conn.workspaceId]), handle: boom }), /boom/);
  assert.equal((await stateOf(p.jobKey)).state, "waiting");
});

test("handler: attempts 1 and 2 requeue and throw, attempt 3 fails the run and does not throw", async () => {
  capture();
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  const boom: typeof routeJob = async () => {
    throw new Error("boom");
  };
  const d = { connected: yes, db: hostDb([conn.workspaceId]), handle: boom };
  for (const attempt of [1, 2]) {
    await assert.rejects(runProcessJob(p, d), /boom/);
    const row = await stateOf(p.jobKey);
    assert.equal(row.state, "waiting");
    assert.equal(row.attempts, attempt);
  }
  await runProcessJob(p, d); // does not throw
  const row = await stateOf(p.jobKey);
  assert.equal(row.state, "failed");
  assert.equal(row.errorCode, "job_failed");
  assert.equal(row.attempts, 3);
  assert.deepEqual(events, [{ channel: "job-complete", payload: { accountId: account.id, connectionId: conn.id, error: true } }]);
  setPublisher(null);
});

test("handler: ReconnectRequired fails the run without retry and marks the connection needs_reconnect", async () => {
  capture();
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  let calls = 0;
  const reconnect: typeof routeJob = async () => {
    calls++;
    throw new UnrecoverableError("needs a new login");
  };
  await runProcessJob(p, { connected: yes, db: hostDb([conn.workspaceId]), handle: reconnect }); // no throw: no retry
  assert.equal(calls, 1);
  const row = await stateOf(p.jobKey);
  assert.equal(row.state, "failed");
  assert.equal(row.errorCode, "needs_reconnect");
  assert.equal((await connectionRepo.findById(conn.id))!.status, "needs_reconnect");
  assert.deepEqual(events, [{ channel: "job-complete", payload: { accountId: account.id, connectionId: conn.id, error: true } }]);
  setPublisher(null);
});

test("handler: progress events update run_jobs and still reach the process-wide publisher", async () => {
  capture();
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  let midRun: Awaited<ReturnType<typeof stateOf>> | undefined;
  const progressing: typeof routeJob = async (_job, o) => {
    await o!.publish!("job-progress", { accountId: account.id, connectionId: conn.id, stage: "fetching", fetched: 4 });
    await o!.publish!("job-progress", { accountId: account.id, connectionId: conn.id, stage: "processing", processed: 3, fetched: 4 });
    midRun = await stateOf(p.jobKey);
    return undefined;
  };
  await runProcessJob(p, { connected: yes, db: hostDb([conn.workspaceId]), handle: progressing });
  assert.equal(midRun!.state, "active");
  assert.equal(midRun!.stage, "processing");
  assert.equal(midRun!.fetched, 4);
  assert.equal(midRun!.processed, 3);
  assert.deepEqual(
    events.map((e) => e.channel),
    ["job-progress", "job-progress", "job-complete"],
  );
  assert.deepEqual(events[2].payload, { accountId: account.id, connectionId: conn.id });
  assert.equal((await stateOf(p.jobKey)).state, "completed");
  setPublisher(null);
});

test("handler: a cancelled (deleted) run is skipped quietly", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  assert.equal(await runJobRepo.removeWaiting(p.jobKey), true);
  const calls: string[] = [];
  await runProcessJob(p, { connected: yes, db: hostDb([conn.workspaceId]), handle: okHandle(calls) });
  assert.deepEqual(calls, []);
});

test("handler: registered on ctx.jobs, a malformed payload is dropped without a retry", async () => {
  const handlers = new Map<string, (p: unknown) => Promise<void>>();
  const jobs: JobsApi = { handle: (name, h) => void handlers.set(name, h), schedule: () => {}, enqueue: async () => {} };
  registerJobs({ jobs, connected: yes, db: hostDb([]), now: () => new Date() });
  await handlers.get(PROCESS_JOB)!({ jobKey: "x", connectionId: "not-a-uuid" });
  await handlers.get(PROCESS_JOB)!(null);
});

test("emailQueue: removeQueuedJobsFor never throws, even with no queue installed", async () => {
  setEmailQueue(null);
  assert.throws(() => getEmailQueue(), QueueNotBound);
  assert.equal(await removeQueuedJobsFor(randomUUID()), 0);
});

// ---------------------------------------------------------------- tick and reaper

const fixedNow = new Date("2026-12-19T10:00:00.000Z");

const registerWith = (queue: RunJobsQueue, enqueued: Enqueued[], db: Pick<ModuleDb, "forEachWorkspace">, mine: string[], now = () => new Date()) => {
  const schedules = new Map<string, () => Promise<void>>();
  const jobs: JobsApi = {
    handle: () => {},
    schedule: (name, cron, handler) => {
      assert.equal(cron, "* * * * *");
      schedules.set(name, handler);
    },
    enqueue: async (name, payload) => void enqueued.push({ name, payload }),
  };
  registerJobs({
    jobs,
    db,
    connected: yes,
    now,
    // Only this test's connections, so the tick never touches other rows of the dev database.
    tick: (o) => runSchedulerTick({ ...o, queue, listScheduled: async () => (await o!.listScheduled!()).filter((c) => mine.includes(c.id)) }),
  });
  return schedules.get(TICK_JOB)!;
};

test("tick: schedules once per workspace, a due connection gets one run, a running one none", async () => {
  const { account, conn: due } = await fresh();
  const { conn: busy } = await fresh();
  for (const c of [due, busy]) await prisma.connection.update({ where: { id: c.id }, data: { scheduleEnabled: true, scheduleType: "interval", intervalMinutes: 5 } });
  await prisma.connection.update({ where: { id: busy.id }, data: { isRunning: true, runningType: "manual" } });

  const { calls, queue } = dispatcher();
  setEmailQueue(queue);
  const visited: string[] = [];
  const db: Pick<ModuleDb, "forEachWorkspace"> = {
    forEachWorkspace: async (fn) => {
      for (const ws of [due.workspaceId, busy.workspaceId, randomUUID()]) {
        visited.push(ws);
        await fn(ws);
      }
    },
  };
  const tickHandler = registerWith(queue, [], db, [due.id, busy.id], () => fixedNow);
  await tickHandler();
  assert.equal(visited.length, 3); // one pass per workspace
  assert.equal(await prisma.runJob.count({ where: { connectionId: due.id } }), 1);
  assert.equal(await prisma.runJob.count({ where: { connectionId: busy.id } }), 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.connectionId, due.id);
  assert.equal(calls[0].payload.workspaceId, due.workspaceId);
  assert.deepEqual(Object.keys(calls[0].payload).sort(), ["connectionId", "jobKey", "priority", "workspaceId"]);
  void account;
  setEmailQueue(null);
});

test("tick: an active run with no heartbeat for 15 min is re-queued once, one with a fresh heartbeat is left alone", async () => {
  const { account, conn: stale } = await fresh();
  const { account: account2, conn: live } = await fresh();
  const { queue } = dispatcher();
  const staleRun = await queued(queue, stale.id, account.id, stale.workspaceId);
  const liveRun = await queued(queue, live.id, account2.id, live.workspaceId);
  const now = new Date();
  for (const [jobKey, ageMs] of [
    [staleRun.jobKey, STALE_AFTER_MS + 60_000],
    [liveRun.jobKey, 60_000],
  ] as const) {
    await prisma.runJob.update({ where: { workspaceId_jobKey: { workspaceId: (await stateOf(jobKey)).workspaceId, jobKey } }, data: { state: "active", attempts: 1, updatedAt: new Date(now.getTime() - ageMs) } });
  }
  await prisma.connection.updateMany({ where: { id: { in: [stale.id, live.id] } }, data: { isRunning: true, runningType: "cron" } });

  const enqueued: Enqueued[] = [];
  const tickHandler = registerWith(queue, enqueued, hostDb([stale.workspaceId, live.workspaceId]), [], () => now);
  await tickHandler();
  assert.equal((await stateOf(staleRun.jobKey)).state, "waiting");
  assert.equal((await stateOf(liveRun.jobKey)).state, "active");
  assert.equal((await connectionRepo.findById(stale.id))!.isRunning, false);
  assert.equal((await connectionRepo.findById(live.id))!.isRunning, true);
  assert.deepEqual(enqueued, [{ name: PROCESS_JOB, payload: { jobKey: staleRun.jobKey, connectionId: stale.id, workspaceId: stale.workspaceId, priority: null } }]);

  await tickHandler(); // a second minute: it is waiting now, not active, so it is not queued again
  assert.equal(enqueued.length, 1);
});

test("tick: a stale run that has used all its attempts is failed instead of re-queued", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  await prisma.runJob.updateMany({ where: { jobKey: p.jobKey }, data: { state: "active", attempts: 3, updatedAt: new Date(Date.now() - STALE_AFTER_MS - 1000) } });
  const enqueued: Enqueued[] = [];
  const reaped = await reapStale({ jobs: { handle: () => {}, schedule: () => {}, enqueue: async (name, payload) => void enqueued.push({ name, payload }) }, now: () => new Date() }, conn.workspaceId);
  assert.equal(reaped, 0);
  assert.equal(enqueued.length, 0);
  assert.equal((await stateOf(p.jobKey)).state, "failed");
});

// ---------------------------------------------------------------- row-level security

const seedWs = async (ws: string, name: string, due: boolean) => {
  const accountId = randomUUID();
  const connectionId = randomUUID();
  const t = (x: string) => `"${s!.schema}"."${x}"`;
  await s!.admin.query(`insert into ${t("accounts")} (id, workspace_id, display_name) values ($1, $2, $3)`, [accountId, ws, name]);
  await s!.admin.query(
    `insert into ${t("connections")} (id, workspace_id, account_id, provider, address, provider_account_id, access_token, refresh_token, schedule_enabled, schedule_type, interval_minutes)
     values ($1, $2, $3, 'gmail', $4, $4, 'a', 'r', $5, 'interval', 5)`,
    [connectionId, ws, accountId, `${name}-${randomUUID()}@rls.test`, due],
  );
  return { workspaceId: ws, accountId, connectionId };
};

test("tick: forEachWorkspace for A never claims B's connection", { skip: rlsSkip }, async () => {
  const A = await seedWs(randomUUID(), "alpha", true);
  const B = await seedWs(randomUUID(), "beta", true);
  const { calls, queue } = dispatcher();
  const enqueued: Enqueued[] = [];
  const count = async (conn: string) => (await s!.admin.query(`select count(*)::int as n from "${s!.schema}"."run_jobs" where connection_id = $1`, [conn])).rows[0].n;

  // The tick reaches the database only through the pool of the workspace in scope, and the default listScheduled (every
  // scheduled connection) is used here, so only row-level security keeps B out.
  const schedules = new Map<string, () => Promise<void>>();
  registerJobs({
    jobs: { handle: () => {}, schedule: (name, _c, h) => void schedules.set(name, h), enqueue: async (name, payload) => void enqueued.push({ name, payload }) },
    connected: yes, db: hostDb([A.workspaceId], (ws, fn) => s!.as(ws, fn)),
    now: () => new Date(),
    tick: (o) => runSchedulerTick({ ...o, queue, listScheduled: async () => connectionRepo.listScheduled() }),
  });
  await s!.as(A.workspaceId, async () => {
    // Called outside a scope: nothing at all is visible to a job (the host's rule); inside, only A's rows.
    assert.equal((await connectionRepo.listScheduled()).length, 1);
  });
  await schedules.get(TICK_JOB)!();
  assert.equal(await count(A.connectionId), 1);
  assert.equal(await count(B.connectionId), 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.connectionId, A.connectionId);

  // And with no workspace in scope the same tick sees nothing.
  await s!.as(null, async () => {
    assert.deepEqual(await connectionRepo.listScheduled(), []);
  });
});

test("tick: the reaper runs per workspace and resets the run lock inside the same scope", { skip: rlsSkip }, async () => {
  const A = await seedWs(randomUUID(), "gamma", false);
  const B = await seedWs(randomUUID(), "delta", false);
  const t = (x: string) => `"${s!.schema}"."${x}"`;
  const keys: Record<string, string> = {};
  for (const w of [A, B]) {
    keys[w.workspaceId] = `stale-${w.workspaceId}`;
    await s!.admin.query(`update ${t("connections")} set is_running = true, running_type = 'cron' where id = $1`, [w.connectionId]);
    await s!.admin.query(
      `insert into ${t("run_jobs")} (id, workspace_id, connection_id, job_key, kind, state, attempts, payload, updated_at)
       values ($1, $2, $3, $4, 'free', 'active', 1, '{}', (now() at time zone 'utc') - interval '16 minutes')`,
      [randomUUID(), w.workspaceId, w.connectionId, keys[w.workspaceId]],
    );
  }
  const enqueued: Enqueued[] = [];
  const schedules = new Map<string, () => Promise<void>>();
  registerJobs({
    jobs: { handle: () => {}, schedule: (name, _c, h) => void schedules.set(name, h), enqueue: async (name, payload) => void enqueued.push({ name, payload }) },
    connected: yes, db: hostDb([A.workspaceId], (ws, fn) => s!.as(ws, fn)), // only A is visited
    now: () => new Date(),
    tick: async () => {},
  });
  await schedules.get(TICK_JOB)!();
  const row = async (key: string) => (await s!.admin.query(`select state from ${t("run_jobs")} where job_key = $1`, [key])).rows[0].state;
  const running = async (id: string) => (await s!.admin.query(`select is_running from ${t("connections")} where id = $1`, [id])).rows[0].is_running;
  assert.equal(await row(keys[A.workspaceId]), "waiting");
  assert.equal(await running(A.connectionId), false);
  assert.equal(await row(keys[B.workspaceId]), "active"); // B's stale run is B's tick's business
  assert.equal(await running(B.connectionId), true);
  assert.deepEqual(enqueued.map((e) => e.payload.workspaceId), [A.workspaceId]);
});

test("handler: under row-level security a run is processed only in its own workspace, never through another's payload", { skip: rlsSkip }, async () => {
  const A = await seedWs(randomUUID(), "eps", false);
  const B = await seedWs(randomUUID(), "zeta", false);
  const { queue } = dispatcher();
  const jobKey = `manual-${randomUUID()}`;
  await s!.as(A.workspaceId, () => queue.add(PROCESS_JOB, dataFor(A.connectionId, A.accountId), { jobId: jobKey }));
  const calls: string[] = [];
  const scoped = <T>(ws: string, fn: () => Promise<T>) => s!.as(ws, fn);
  const status = async () => (await s!.admin.query(`select state, attempts from "${s!.schema}"."run_jobs" where job_key = $1`, [jobKey])).rows[0];

  // A's run, but the payload (forged or wrong) names B's workspace: B's scope cannot see the row, so nothing happens.
  await runProcessJob({ jobKey, connectionId: A.connectionId, workspaceId: B.workspaceId }, { connected: yes, db: hostDb([A.workspaceId, B.workspaceId], scoped), handle: okHandle(calls) });
  assert.deepEqual(calls, []);
  assert.deepEqual(await status(), { state: "waiting", attempts: 0 });

  // The right payload under the host's loop over both workspaces: processed once, in A.
  await runProcessJob({ jobKey, connectionId: A.connectionId, workspaceId: A.workspaceId }, { connected: yes, db: hostDb([B.workspaceId, A.workspaceId], scoped), handle: okHandle(calls) });
  assert.deepEqual(calls, [jobKey]);
  assert.deepEqual(await status(), { state: "completed", attempts: 1 });
});

// ---------------------------------------------------------------- fix round 1: robustness

const setUpdatedAt = (jobKey: string, at: Date, extra: Record<string, unknown> = {}) =>
  prisma.runJob.updateMany({ where: { jobKey }, data: { updatedAt: at, ...extra } });
const ago = (ms: number) => new Date(Date.now() - ms);
const noJobs = (enqueued: Enqueued[]): JobsApi => ({ handle: () => {}, schedule: () => {}, enqueue: async (name, payload) => void enqueued.push({ name, payload }) });

test("reaper: a stale run that is still in flight in this process is left alone", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  await prisma.connection.update({ where: { id: conn.id }, data: { isRunning: true, runningType: "cron" } });
  const enqueued: Enqueued[] = [];
  let reapedMidRun = -1;
  const sleeping: typeof routeJob = async () => {
    // The laptop slept: the heartbeat is old, but this process is still inside the run.
    await setUpdatedAt(p.jobKey, ago(STALE_AFTER_MS + 60_000));
    reapedMidRun = await reapStale({ jobs: noJobs(enqueued), now: () => new Date() }, conn.workspaceId);
    assert.equal((await stateOf(p.jobKey)).state, "active");
    return undefined;
  };
  await runProcessJob(p, { connected: yes, db: hostDb([conn.workspaceId]), handle: sleeping });
  assert.equal(reapedMidRun, 0);
  assert.deepEqual(enqueued, []);
  assert.equal((await stateOf(p.jobKey)).state, "completed");

  // Once the process is out of the run, an old active run (a crash) is reaped again.
  const second = await queued(queue, conn.id, account.id, conn.workspaceId);
  await prisma.runJob.updateMany({ where: { jobKey: second.jobKey }, data: { state: "active", attempts: 1, updatedAt: ago(STALE_AFTER_MS + 60_000) } });
  assert.equal(await reapStale({ jobs: noJobs(enqueued), now: () => new Date() }, conn.workspaceId), 1);
});

const countingTimers = () => {
  const live = new Set<unknown>();
  let sets = 0;
  let clears = 0;
  const timers: Timers = {
    set: (fn, ms) => {
      sets++;
      const t = setInterval(fn, ms);
      t.unref();
      live.add(t);
      return t;
    },
    clear: (h) => {
      clears++;
      clearInterval(h as NodeJS.Timeout);
      live.delete(h);
    },
  };
  return { timers, live, counts: () => ({ sets, clears }) };
};

test("heartbeat: a long run with no progress events keeps updated_at fresh and the timer is cleared on success and on throw", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  const t = countingTimers();

  let seen: Date | undefined;
  const longRun: typeof routeJob = async () => {
    await setUpdatedAt(p.jobKey, ago(60 * 60_000)); // no heartbeat for an hour...
    await new Promise((r) => setTimeout(r, 250)); // ...and no progress event while a slow call runs
    seen = (await stateOf(p.jobKey)).updatedAt;
    return undefined;
  };
  await runProcessJob(p, { connected: yes, db: hostDb([conn.workspaceId]), handle: longRun, heartbeatMs: 30, timers: t.timers });
  assert.ok(seen && Date.now() - seen.getTime() < 10_000, "the timer bumped updated_at while nothing else did");
  assert.deepEqual(t.counts(), { sets: 1, clears: 1 });
  assert.equal(t.live.size, 0);

  // On throw (attempt 1 of a failing run) the timer goes too.
  const q2 = await queued(queue, conn.id, account.id, conn.workspaceId);
  const boom: typeof routeJob = async () => {
    throw new Error("boom");
  };
  await assert.rejects(runProcessJob(q2, { connected: yes, db: hostDb([conn.workspaceId]), handle: boom, heartbeatMs: 30, timers: t.timers }), /boom/);
  assert.deepEqual(t.counts(), { sets: 2, clears: 2 });
  assert.equal(t.live.size, 0);

  // A duplicate delivery that claims nothing starts no timer.
  await runProcessJob(p, { connected: yes, db: hostDb([conn.workspaceId]), handle: longRun, heartbeatMs: 30, timers: t.timers });
  assert.deepEqual(t.counts(), { sets: 2, clears: 2 });

  // The default timer is unref'ed and cleared: watch the global interval functions for the one this run creates (10 ms).
  const made: NodeJS.Timeout[] = [];
  const cleared: unknown[] = [];
  const realSet = global.setInterval;
  const realClear = global.clearInterval;
  global.setInterval = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    const h = (realSet as any)(fn, ms, ...rest) as NodeJS.Timeout;
    if (ms === 10) made.push(h);
    return h;
  }) as typeof setInterval;
  global.clearInterval = ((h: any) => {
    cleared.push(h);
    return realClear(h);
  }) as typeof clearInterval;
  try {
    const q3 = await queued(queue, conn.id, account.id, conn.workspaceId);
    await runProcessJob(q3, { connected: yes, db: hostDb([conn.workspaceId]), handle: okHandle(), heartbeatMs: 10 });
  } finally {
    global.setInterval = realSet;
    global.clearInterval = realClear;
  }
  assert.equal(made.length, 1);
  assert.equal(made[0].hasRef(), false, "the heartbeat timer does not keep the process alive");
  assert.ok(cleared.includes(made[0]), "and it is cleared when the run ends");
});

test("reaper: a waiting run older than STALE_WAITING_MS is re-enqueued once and not again in the next pass", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const old = await queued(queue, conn.id, account.id, conn.workspaceId);
  const { account: a2, conn: c2 } = await fresh();
  const young = await queued(queue, c2.id, a2.id, c2.workspaceId);
  await setUpdatedAt(old.jobKey, ago(STALE_WAITING_MS + 60_000));
  await setUpdatedAt(young.jobKey, ago(STALE_WAITING_MS - 60_000));
  const enqueued: Enqueued[] = [];
  const reap = (ws: string) => reapStale({ jobs: noJobs(enqueued), now: () => new Date() }, ws);

  assert.equal(await reap(conn.workspaceId), 1);
  assert.deepEqual(enqueued, [{ name: PROCESS_JOB, payload: { jobKey: old.jobKey, connectionId: conn.id, workspaceId: conn.workspaceId, priority: null } }]);
  assert.ok(Date.now() - (await stateOf(old.jobKey)).updatedAt.getTime() < 10_000, "re-delivery bumps updated_at");
  assert.equal((await stateOf(old.jobKey)).state, "waiting");
  assert.equal(await reap(conn.workspaceId), 0); // the next pass leaves it alone
  assert.equal(enqueued.length, 1);
  assert.equal(await reap(c2.workspaceId), 0); // a young waiting run is not touched
  assert.equal(enqueued.length, 1);

  // The re-delivered run is processed once by the handler (a duplicate of the lost delivery would find it claimed).
  const calls: string[] = [];
  const d = { connected: yes, db: hostDb([conn.workspaceId]), handle: okHandle(calls) };
  await Promise.all([runProcessJob(old, d), runProcessJob(old, d)]);
  assert.deepEqual(calls, [old.jobKey]);
});

test("reaper: waiting run with attempts>=3 is not re-enqueued", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  await setUpdatedAt(p.jobKey, ago(STALE_WAITING_MS + 60_000), { attempts: 3 });
  const enqueued: Enqueued[] = [];
  assert.equal(await reapStale({ jobs: noJobs(enqueued), now: () => new Date() }, conn.workspaceId), 0);
  assert.deepEqual(enqueued, []);
});

test("reaper: a failing enqueue of a waiting run leaves it waiting for the next pass", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  await setUpdatedAt(p.jobKey, ago(STALE_WAITING_MS + 60_000));
  const down: JobsApi = { handle: () => {}, schedule: () => {}, enqueue: async () => { throw new Error("runner down"); } };
  assert.equal(await reapStale({ jobs: down, now: () => new Date() }, conn.workspaceId), 0);
  assert.equal((await stateOf(p.jobKey)).state, "waiting");
});

test("handler: a payload naming workspace A cannot claim a run of workspace B", async () => {
  const { account: accA, conn: connA } = await fresh();
  const { account: accB, conn: connB } = await fresh();
  const { queue } = dispatcher();
  const runB = await queued(queue, connB.id, accB.id, connB.workspaceId);
  const calls: string[] = [];
  // Forged: B's key and connection, A's workspace. Standalone has no row-level wall: the claim itself is scoped.
  await runProcessJob({ ...runB, workspaceId: connA.workspaceId }, { connected: yes, db: hostDb([connA.workspaceId, connB.workspaceId]), handle: okHandle(calls) });
  assert.deepEqual(calls, []);
  const row = await stateOf(runB.jobKey);
  assert.equal(row.state, "waiting");
  assert.equal(row.attempts, 0);
  void accA;
  // A same-named run of A is A's own: claimed by A's payload, B's stays waiting.
  await prisma.runJob.create({ data: { workspaceId: connA.workspaceId, connectionId: connA.id, jobKey: runB.jobKey, kind: "free", payload: {} } });
  await runProcessJob({ jobKey: runB.jobKey, connectionId: connA.id, workspaceId: connA.workspaceId }, { connected: yes, db: hostDb([connA.workspaceId]), handle: okHandle(calls) });
  assert.deepEqual(calls, [runB.jobKey]);
  assert.equal((await stateOf(runB.jobKey)).state, "waiting", "B's run with the same key is untouched");
  assert.equal((await prisma.runJob.findFirst({ where: { jobKey: runB.jobKey, workspaceId: connA.workspaceId } }))!.state, "completed");
});

// Replaces a repository function for one test (the registerJobs module reads it through the namespace at call time).
const patched = async <K extends keyof typeof runJobRepo>(name: K, wrap: (orig: (typeof runJobRepo)[K]) => (typeof runJobRepo)[K], fn: () => Promise<void>) => {
  const repo = runJobRepo as unknown as Record<string, unknown>;
  const orig = repo[name as string];
  repo[name as string] = wrap(orig as (typeof runJobRepo)[K]);
  try {
    await fn();
  } finally {
    repo[name as string] = orig;
  }
};

test("reaper: a heartbeat arriving between staleActive and requeue wins (no requeue, lock untouched)", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  await prisma.runJob.updateMany({ where: { jobKey: p.jobKey }, data: { state: "active", attempts: 1, updatedAt: ago(STALE_AFTER_MS + 60_000) } });
  await prisma.connection.update({ where: { id: conn.id }, data: { isRunning: true, runningType: "cron" } });
  const enqueued: Enqueued[] = [];
  await patched(
    "staleActive",
    (orig) => async (before) => {
      const listed = await orig(before); // the reaper sees the old heartbeat...
      await runJobRepo.progress(conn.id, {}); // ...and the worker's heartbeat lands right after
      return listed;
    },
    async () => {
      assert.equal(await reapStale({ jobs: noJobs(enqueued), now: () => new Date() }, conn.workspaceId), 0);
    },
  );
  assert.equal((await stateOf(p.jobKey)).state, "active");
  assert.deepEqual(enqueued, []);
  assert.equal((await connectionRepo.findById(conn.id))!.isRunning, true, "the lock is untouched");
});

test("reaper: cap path publishes job-complete error and prunes", async () => {
  capture();
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  await prisma.runJob.updateMany({ where: { jobKey: p.jobKey }, data: { state: "active", attempts: 3, updatedAt: ago(STALE_AFTER_MS + 60_000) } });
  await prisma.connection.update({ where: { id: conn.id }, data: { isRunning: true, runningType: "cron" } });
  const pruned: string[] = [];
  const enqueued: Enqueued[] = [];
  await patched(
    "prune",
    (orig) => async (connectionId, keep) => {
      pruned.push(connectionId);
      return orig(connectionId, keep);
    },
    async () => {
      assert.equal(await reapStale({ jobs: noJobs(enqueued), now: () => new Date() }, conn.workspaceId), 0);
    },
  );
  const row = await stateOf(p.jobKey);
  assert.equal(row.state, "failed");
  assert.equal(row.errorCode, "job_failed");
  assert.deepEqual(enqueued, []);
  assert.equal((await connectionRepo.findById(conn.id))!.isRunning, false);
  assert.deepEqual(events, [{ channel: "job-complete", payload: { accountId: account.id, connectionId: conn.id, error: true } }]);
  assert.deepEqual(pruned, [conn.id]);
  setPublisher(null);
});

test("handler: under row-level security a payload naming workspace A cannot claim a run of workspace B", { skip: rlsSkip }, async () => {
  const A = await seedWs(randomUUID(), "eta", false);
  const B = await seedWs(randomUUID(), "theta", false);
  const { queue } = dispatcher();
  const jobKey = `manual-${randomUUID()}`;
  await s!.as(B.workspaceId, () => queue.add(PROCESS_JOB, dataFor(B.connectionId, B.accountId), { jobId: jobKey }));
  const calls: string[] = [];
  const scoped = <T>(ws: string, fn: () => Promise<T>) => s!.as(ws, fn);
  await runProcessJob({ jobKey, connectionId: B.connectionId, workspaceId: A.workspaceId }, { connected: yes, db: hostDb([A.workspaceId, B.workspaceId], scoped), handle: okHandle(calls) });
  assert.deepEqual(calls, []);
  const r = await s!.admin.query(`select state, attempts from "${s!.schema}"."run_jobs" where job_key = $1`, [jobKey]);
  assert.deepEqual(r.rows[0], { state: "waiting", attempts: 0 });
});

test("heartbeat: the timer keeps the run's workspace scope under row-level security", { skip: rlsSkip }, async () => {
  const A = await seedWs(randomUUID(), "iota", false);
  const { queue } = dispatcher();
  const jobKey = `manual-${randomUUID()}`;
  await s!.as(A.workspaceId, () => queue.add(PROCESS_JOB, dataFor(A.connectionId, A.accountId), { jobId: jobKey }));
  const t = (x: string) => `"${s!.schema}"."${x}"`;
  let age: unknown;
  const longRun: typeof routeJob = async () => {
    await s!.admin.query(`update ${t("run_jobs")} set updated_at = (now() at time zone 'utc') - interval '1 hour' where job_key = $1`, [jobKey]);
    await new Promise((r) => setTimeout(r, 250));
    // Read while the run is still active (finishing the run touches the row too).
    age = (await s!.admin.query(`select extract(epoch from ((now() at time zone 'utc') - updated_at)) as secs from ${t("run_jobs")} where job_key = $1`, [jobKey])).rows[0].secs;
    return undefined;
  };
  await runProcessJob({ jobKey, connectionId: A.connectionId, workspaceId: A.workspaceId }, { connected: yes, db: hostDb([A.workspaceId], (ws, fn) => s!.as(ws, fn)), handle: longRun, heartbeatMs: 30 });
  assert.ok(Number(age) < 60, `heartbeat refreshed updated_at inside the workspace scope (age ${age}s)`);
});

// ---------------------------------------------------------------- time limit

// Timers a test drives by hand: nothing is real.
const manualTimers = () => {
  const intervals: { fn: () => void; ms: number }[] = [];
  const afters: { fn: () => void; ms: number }[] = [];
  const live = new Set<unknown>();
  const timers: Timers = {
    set: (fn, ms) => {
      const h = { fn, ms };
      intervals.push(h);
      live.add(h);
      return h;
    },
    clear: (h) => void live.delete(h),
    after: (fn, ms) => {
      const h = { fn, ms };
      afters.push(h);
      live.add(h);
      return h;
    },
    cancel: (h) => void live.delete(h),
  };
  return { timers, intervals, afters, live };
};
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 1000 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), "condition was not reached");
};

test("limit: a handler that outlives maxRunMs ends the run failed job_failed, releases the lock and the key; a late settlement changes nothing", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => void unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    capture();
    for (const how of ["resolves late", "rejects late"] as const) {
      const { account, conn } = await fresh();
      await prisma.connection.update({ where: { id: conn.id }, data: { isRunning: true, runningType: "manual" } });
      const { queue } = dispatcher();
      const p = await queued(queue, conn.id, account.id, conn.workspaceId);
      const t = manualTimers();
      const before = inFlightCount();
      let settle!: () => void;
      const hung: typeof routeJob = () =>
        new Promise((resolve, reject) => {
          settle = () => (how === "resolves late" ? resolve(undefined) : reject(new Error("late failure")));
        });

      const running = runProcessJob(p, { connected: yes, db: hostDb([conn.workspaceId]), handle: hung, timers: t.timers, heartbeatMs: 5, maxRunMs: 1234 });
      await until(() => t.afters.length === 1);
      assert.equal(t.afters[0]!.ms, 1234);
      assert.equal(inFlightCount(), before + 1);
      assert.equal((await stateOf(p.jobKey)).state, "active");

      t.afters[0]!.fn(); // the limit
      await running; // does not throw: retrying a hang would only hang again
      const row = await stateOf(p.jobKey);
      assert.equal(row.state, "failed", how);
      assert.equal(row.errorCode, "job_failed");
      assert.equal((await connectionRepo.findById(conn.id))!.isRunning, false, "the connection's run lock is released");
      assert.equal(inFlightCount(), before, "the key is no longer in flight");
      assert.equal(t.live.size, 0, "heartbeat and limit timers are gone");
      assert.ok(events.some((e) => e.channel === "job-complete" && e.payload.error === true && e.payload.connectionId === conn.id));

      settle(); // the abandoned handler finishes after all
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      const after = await stateOf(p.jobKey);
      assert.equal(after.state, "failed");
      assert.equal(after.errorCode, "job_failed");
      // And nothing can turn a finished run back: finish only updates active rows.
      await runJobRepo.finish(p.jobKey, "completed");
      assert.equal((await stateOf(p.jobKey)).state, "failed");

      // A second delivery for the same connection claims a fresh run and completes it.
      const again = await queued(queue, conn.id, account.id, conn.workspaceId);
      await runProcessJob(again, { connected: yes, db: hostDb([conn.workspaceId]), handle: okHandle() });
      assert.equal((await stateOf(again.jobKey)).state, "completed");
    }
    assert.deepEqual(unhandled, [], "no unhandled rejection");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("limit: a run that ends in time clears its limit timer and never times out afterwards", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, conn.workspaceId);
  const t = manualTimers();
  await runProcessJob(p, { connected: yes, db: hostDb([conn.workspaceId]), handle: okHandle(), timers: t.timers, maxRunMs: 50 });
  assert.equal((await stateOf(p.jobKey)).state, "completed");
  assert.equal(t.afters.length, 1);
  assert.equal(t.live.size, 0);
});

// ----- An account that disconnected the app: Hina runs jobs per app, so the module asks before it touches the account. -----

test("handler: a workspace that disconnected the app is not processed; its waiting run goes and the mailbox is freed", async () => {
  const { account, conn } = await fresh();
  const { queue } = dispatcher();
  const p = await queued(queue, conn.id, account.id, account.workspaceId);
  await connectionRepo.claimCronRun(conn.id);
  let handled = 0;

  await runProcessJob(p, { connected: async () => false, db: hostDb([account.workspaceId]), handle: async () => void handled++ });

  assert.equal(handled, 0);
  assert.equal(await prisma.runJob.count({ where: { jobKey: p.jobKey } }), 0);
  assert.equal((await connectionRepo.findById(conn.id))!.isRunning, false);
});

test("tick: a workspace that disconnected the app gets no scheduled run; a connected one still does", async () => {
  const off = await fresh();
  const on = await fresh();
  const jobs = fakeJobs();
  const ticked: string[] = [];
  registerJobs({
    jobs,
    db: hostDb([off.account.workspaceId, on.account.workspaceId]),
    connected: async (ws) => ws === on.account.workspaceId,
    now: () => new Date(),
    tick: async (deps) => void ticked.push(...(await deps!.listScheduled!()).map((c) => c.workspaceId)),
  });
  for (const c of [off.conn, on.conn]) await prisma.connection.update({ where: { id: c.id }, data: { scheduleEnabled: true } });

  await jobs.schedules.find((s) => s.name === TICK_JOB)!.fn();

  assert.deepEqual(ticked, [on.account.workspaceId]);
});
