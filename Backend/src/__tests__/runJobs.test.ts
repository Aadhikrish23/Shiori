import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { prisma } from "../db/prisma";
import { createApp } from "../app";
import * as connectionRepo from "../repositories/connectionRepo";
import * as runJobRepo from "../repositories/runJobRepo";
import { OwnerNotFound } from "../repositories/workspace";
import { LIVE_STATES, QueueNotBound, getEmailQueue, setEmailQueue } from "../queue/emailQueue";
import { RunJobsQueue } from "../queue/runJobsQueue";
import { setMailTransport } from "../services/mailer";
import { setGoogleConnectClient, setOnConnectionRemoved } from "../services/connectionService";
import { captureMail, cleanupAccounts, listen, makeAccount, makeConnection, newRun, signIn } from "./helpers/fakes";

// Job state in the database: the repository, the EmailQueue over it and the status route, against the real local Postgres.
// Everything is created under accounts that the tests delete afterwards (the cascade removes connections and runs).
const run = newRun("rj");
const accounts: string[] = [];
const servers: Server[] = [];

after(async () => {
  setEmailQueue(null);
  setMailTransport(null);
  setGoogleConnectClient(null);
  setOnConnectionRemoved(null);
  for (const s of servers) s.close();
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

type Enqueued = { name: string; payload: any };
const fakeEnqueue = () => {
  const calls: Enqueued[] = [];
  const queue = new RunJobsQueue({
    enqueue: async (name, payload) => {
      calls.push({ name, payload });
    },
  });
  return { calls, queue };
};

let n = 0;
const fresh = async () => {
  const account = await makeAccount();
  accounts.push(account.id);
  const conn = await makeConnection(account.id, `${run}-${n++}@x.test`);
  return { account, conn };
};

const dataFor = (connectionId: string, accountId: string, extra: Record<string, unknown> = {}) => ({
  connectionId,
  accountId,
  jobType: "free",
  traceId: `trace-${connectionId}`,
  ...extra,
});

test("runJobs: add creates one waiting row and enqueues once with only ids in the payload", async () => {
  const { account, conn } = await fresh();
  const { calls, queue } = fakeEnqueue();
  const jobKey = `manual-${conn.id}-1`;

  const added = await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: jobKey, priority: 2 });
  assert.equal(added.id, jobKey);

  const row = (await runJobRepo.find(jobKey))!;
  assert.equal(row.state, "waiting");
  assert.equal(row.connectionId, conn.id);
  assert.equal(row.workspaceId, conn.workspaceId);
  assert.equal(row.priority, 2);
  assert.equal(row.attempts, 0);
  assert.equal(row.fetched, 0);
  assert.equal(row.processed, 0);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "process-user-emails");
  assert.deepEqual(calls[0].payload, { jobKey, connectionId: conn.id, workspaceId: conn.workspaceId, priority: 2 });

  // No priority: the key is still there, empty.
  const second = await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: `${jobKey}-b` });
  assert.equal(second.id, `${jobKey}-b`);
  assert.deepEqual(calls[1].payload, { jobKey: `${jobKey}-b`, connectionId: conn.id, workspaceId: conn.workspaceId, priority: null });
});

test("runJobs: the stored payload keeps the run's parameters and nothing else", async () => {
  const { account, conn } = await fresh();
  const { queue } = fakeEnqueue();
  const jobKey = `bulk-${conn.id}-1`;
  await queue.add(
    "process-user-emails",
    {
      ...dataFor(conn.id, account.id, { jobType: "bulk", includeProcessed: true, startTime: new Date("2026-12-01T00:00:00Z"), endTime: new Date("2026-12-02T00:00:00Z") }),
      // Things that must never be stored, even if a caller hands them in.
      subject: "SECRET SUBJECT",
      accessToken: "SECRET TOKEN",
      address: "someone@secret.test",
    },
    { jobId: jobKey, priority: 5 },
  );
  const payload = (await runJobRepo.find(jobKey))!.payload as Record<string, unknown>;
  assert.deepEqual(Object.keys(payload).sort(), ["accountId", "connectionId", "endTime", "includeProcessed", "jobType", "startTime", "traceId"]);
  assert.equal(payload.startTime, "2026-12-01T00:00:00.000Z");
  assert.ok(!JSON.stringify(payload).includes("SECRET"));
  // What the job reads back is the stored parameters.
  const job = (await queue.getJob(jobKey))!;
  assert.equal(job.data.jobType, "bulk");
  assert.equal(job.data.connectionId, conn.id);
});

test("runJobs: the same jobKey twice makes one row and one enqueue", async () => {
  const { account, conn } = await fresh();
  const { calls, queue } = fakeEnqueue();
  const jobKey = `cron-${conn.id}-1`;
  await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: jobKey });
  const again = await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: jobKey });
  assert.equal(again.id, jobKey);
  assert.equal(calls.length, 1);
  assert.equal(await prisma.runJob.count({ where: { jobKey } }), 1);

  const first = await runJobRepo.create(conn.id, conn.workspaceId, { jobKey: "k-1", kind: "free", payload: {} });
  assert.equal(first.created, true);
  const dup = await runJobRepo.create(conn.id, conn.workspaceId, { jobKey: "k-1", kind: "free", payload: {} });
  assert.equal(dup.created, false);
  assert.equal(dup.row.id, first.row.id);
});

test("runJobs: a failed enqueue leaves no waiting row behind, so the same key can be tried again", async () => {
  const { account, conn } = await fresh();
  let fail = true;
  const calls: Enqueued[] = [];
  const queue = new RunJobsQueue({
    enqueue: async (name, payload) => {
      if (fail) throw new Error("host down");
      calls.push({ name, payload });
    },
  });
  const jobKey = `manual-${conn.id}-2`;
  await assert.rejects(queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: jobKey }), /host down/);
  assert.equal(await runJobRepo.find(jobKey), null);
  fail = false;
  await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: jobKey });
  assert.equal(calls.length, 1);
  assert.equal((await runJobRepo.find(jobKey))!.state, "waiting");
});

test("runJobs: add for an unknown connection is refused and enqueues nothing", async () => {
  const { calls, queue } = fakeEnqueue();
  await assert.rejects(
    queue.add("process-user-emails", { connectionId: "11111111-2222-4333-8444-555555555555", accountId: "x" }, { jobId: "nope" }),
    (e: unknown) => e instanceof OwnerNotFound,
  );
  assert.equal(calls.length, 0);
  // A workspace id that is not the connection's own is refused too.
  const { conn } = await fresh();
  await assert.rejects(
    runJobRepo.create(conn.id, "11111111-2222-4333-8444-555555555555", { jobKey: "wrong-ws", kind: "free", payload: {} }),
    (e: unknown) => e instanceof OwnerNotFound,
  );
});

test("runJobs: claim succeeds once, a second claim of the same key returns null", async () => {
  const { conn } = await fresh();
  const jobKey = `claim-${conn.id}`;
  await runJobRepo.create(conn.id, conn.workspaceId, { jobKey, kind: "free", payload: {} });

  const won = await runJobRepo.claim(jobKey, conn.workspaceId);
  assert.ok(won);
  assert.equal(won.state, "active");
  assert.equal(won.attempts, 1);
  assert.ok(won.startedAt);
  assert.equal(await runJobRepo.claim(jobKey, conn.workspaceId), null);
  assert.equal(await runJobRepo.claim(`${jobKey}-missing`, conn.workspaceId), null);
  assert.equal((await runJobRepo.find(jobKey))!.attempts, 1);

  // 100 workers race for one run: exactly one wins.
  const racing = `race-${conn.id}`;
  await runJobRepo.create(conn.id, conn.workspaceId, { jobKey: racing, kind: "free", payload: {} });
  const results = await Promise.all(Array.from({ length: 100 }, () => runJobRepo.claim(racing, conn.workspaceId)));
  assert.equal(results.filter((r) => r !== null).length, 1, "exactly one claim wins");
  const row = (await runJobRepo.find(racing))!;
  assert.equal(row.state, "active");
  assert.equal(row.attempts, 1);
});

test("runJobs: progress, finish and requeue move one run through its life", async () => {
  const { conn } = await fresh();
  const jobKey = `life-${conn.id}`;
  await runJobRepo.create(conn.id, conn.workspaceId, { jobKey, kind: "free", payload: {} });

  // Nothing active yet: progress touches nothing.
  await runJobRepo.progress(conn.id, { stage: "fetching", fetched: 5 });
  assert.equal((await runJobRepo.find(jobKey))!.stage, null);

  await runJobRepo.claim(jobKey, conn.workspaceId);
  const before = (await runJobRepo.find(jobKey))!.updatedAt;
  await new Promise((r) => setTimeout(r, 15));
  await runJobRepo.progress(conn.id, { stage: "fetching", fetched: 10 });
  let row = (await runJobRepo.find(jobKey))!;
  assert.equal(row.stage, "fetching");
  assert.equal(row.fetched, 10);
  assert.equal(row.processed, 0);
  assert.ok(row.updatedAt > before, "progress bumps updated_at (heartbeat)");
  await runJobRepo.progress(conn.id, { processed: 4 });
  row = (await runJobRepo.find(jobKey))!;
  assert.equal(row.stage, "fetching", "a patch leaves the other fields alone");
  assert.equal(row.fetched, 10);
  assert.equal(row.processed, 4);

  await runJobRepo.requeue(jobKey);
  assert.equal((await runJobRepo.find(jobKey))!.state, "waiting");
  await runJobRepo.requeue(jobKey); // not active any more: nothing to do
  assert.equal((await runJobRepo.find(jobKey))!.state, "waiting");

  await runJobRepo.finish(jobKey, "completed"); // a waiting run cannot finish
  assert.equal((await runJobRepo.find(jobKey))!.state, "waiting");
  await runJobRepo.claim(jobKey, conn.workspaceId);
  assert.equal((await runJobRepo.find(jobKey))!.attempts, 2);
  await runJobRepo.finish(jobKey, "failed", "reconnect_required");
  row = (await runJobRepo.find(jobKey))!;
  assert.equal(row.state, "failed");
  assert.equal(row.errorCode, "reconnect_required");
  await runJobRepo.finish(jobKey, "completed"); // already finished: stays as it was
  assert.equal((await runJobRepo.find(jobKey))!.state, "failed");
});

test("runJobs: listByStates, removeWaiting and staleActive", async () => {
  const { conn } = await fresh();
  const other = await fresh();
  const keys = ["w", "a", "c"].map((s) => `list-${s}-${conn.id}`);
  for (const jobKey of keys) await runJobRepo.create(conn.id, conn.workspaceId, { jobKey, kind: "free", payload: {} });
  await runJobRepo.create(other.conn.id, other.conn.workspaceId, { jobKey: `list-o-${other.conn.id}`, kind: "free", payload: {} });
  await runJobRepo.claim(keys[1], conn.workspaceId);
  await runJobRepo.claim(keys[2], conn.workspaceId);
  await runJobRepo.finish(keys[2], "completed");

  const ids = [conn.id];
  assert.deepEqual((await runJobRepo.listByStates(["waiting"], ids)).map((r) => r.jobKey), [keys[0]]);
  assert.deepEqual((await runJobRepo.listByStates(["active", "completed"], ids)).map((r) => r.jobKey).sort(), [keys[1], keys[2]].sort());
  assert.deepEqual(await runJobRepo.listByStates(["waiting"], []), []);
  assert.deepEqual(await runJobRepo.listByStates(["waiting"], ["not-a-uuid"]), []);
  const both = await runJobRepo.listByStates(["waiting"], [conn.id, other.conn.id]);
  assert.equal(both.length, 2);

  assert.equal(await runJobRepo.removeWaiting(keys[1]), false, "an active run is not removed");
  assert.equal(await runJobRepo.removeWaiting(keys[0]), true);
  assert.equal(await runJobRepo.removeWaiting(keys[0]), false);

  // staleActive: active runs whose heartbeat is older than the given time.
  assert.ok((await runJobRepo.staleActive(new Date(Date.now() + 60_000))).some((r) => r.jobKey === keys[1]));
  assert.ok(!(await runJobRepo.staleActive(new Date(Date.now() - 60_000))).some((r) => r.jobKey === keys[1]));
  assert.ok(!(await runJobRepo.staleActive(new Date(Date.now() + 60_000))).some((r) => r.jobKey === keys[2]), "finished runs are never stale");
});

test("runJobs: getJob maps waiting/prioritized/active/completed/failed states like BullMQ", async () => {
  const { account, conn } = await fresh();
  const { queue } = fakeEnqueue();
  const add = (id: string, priority?: number) =>
    queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: id, ...(priority ? { priority } : {}) });
  const ids = ["plain", "prio", "act", "done", "bad"].map((s) => `map-${s}-${conn.id}`);
  await add(ids[0]);
  await add(ids[1], 5);
  await add(ids[2]);
  await add(ids[3]);
  await add(ids[4]);
  await runJobRepo.claim(ids[2], conn.workspaceId);
  await runJobRepo.claim(ids[3], conn.workspaceId);
  await runJobRepo.finish(ids[3], "completed");
  await runJobRepo.claim(ids[4], conn.workspaceId);
  await runJobRepo.finish(ids[4], "failed", "boom");

  const states = await Promise.all(ids.map(async (id) => (await queue.getJob(id))!.getState()));
  assert.deepEqual(states, ["waiting", "prioritized", "active", "completed", "failed"]);
  assert.equal(await queue.getJob(`map-missing-${conn.id}`), null);
  const job = (await queue.getJob(ids[1]))!;
  assert.equal(job.id, ids[1]);
  assert.equal(job.data.connectionId, conn.id);
});

test("runJobs: remove deletes a waiting run and refuses an active one (\"Job is locked\")", async () => {
  const { account, conn } = await fresh();
  const { queue } = fakeEnqueue();
  const waiting = `rm-w-${conn.id}`;
  const active = `rm-a-${conn.id}`;
  await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: waiting });
  await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: active });
  await runJobRepo.claim(active, conn.workspaceId);

  await (await queue.getJob(waiting))!.remove();
  assert.equal(await runJobRepo.find(waiting), null);
  await assert.rejects((await queue.getJob(active))!.remove(), /Job is locked/);
  assert.equal((await runJobRepo.find(active))!.state, "active");
});

test("runJobs: getJobs(LIVE_STATES) returns waiting+active only", async () => {
  const { account, conn } = await fresh();
  const { queue } = fakeEnqueue();
  const ids = ["w", "p", "a", "c", "f"].map((s) => `live-${s}-${conn.id}`);
  for (const [i, id] of ids.entries()) {
    await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: id, ...(i === 1 ? { priority: 3 } : {}) });
  }
  await runJobRepo.claim(ids[2], conn.workspaceId);
  await runJobRepo.claim(ids[3], conn.workspaceId);
  await runJobRepo.finish(ids[3], "completed");
  await runJobRepo.claim(ids[4], conn.workspaceId);
  await runJobRepo.finish(ids[4], "failed");

  const mine = (jobs: { id?: string }[]) => jobs.map((j) => j.id!).filter((id) => id.endsWith(conn.id)).sort();
  assert.deepEqual(mine(await queue.getJobs(LIVE_STATES)), [ids[0], ids[1], ids[2]].sort());
  assert.deepEqual(mine(await queue.getJobs(["waiting"])), [ids[0]], "a run with a priority is prioritized, not waiting");
  assert.deepEqual(mine(await queue.getJobs(["prioritized"])), [ids[1]]);
  assert.deepEqual(mine(await queue.getJobs(["active"])), [ids[2]]);
  assert.deepEqual(mine(await queue.getJobs(["completed", "failed"])), [ids[3], ids[4]].sort());
  assert.deepEqual(mine(await queue.getJobs(["delayed", "paused"])), []);
});

test("runJobs: removeQueuedJobsFor clears the waiting runs of a connection and leaves an active one", async () => {
  const { account, conn } = await fresh();
  const { queue } = fakeEnqueue();
  const { removeQueuedJobsFor } = await import("../queue/emailQueue");
  const w = `rq-w-${conn.id}`;
  const a = `rq-a-${conn.id}`;
  await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: w });
  await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: a });
  await runJobRepo.claim(a, conn.workspaceId);
  assert.equal(await removeQueuedJobsFor(conn.id, queue), 1);
  assert.equal(await runJobRepo.find(w), null);
  assert.equal((await runJobRepo.find(a))!.state, "active");
});

test("runJobs: status route returns stage, fetched, processed for an active run and status idle for none", async () => {
  const { createServer } = await import("node:http");
  const { app } = createApp({ legacyRoutes: false, rateLimit: false });
  const server = createServer(app);
  servers.push(server);
  const base = await listen(server);
  captureMail();
  const s = await signIn(() => base, `${run}-route@test.local`);
  accounts.push(s.accountId);
  const active = await makeConnection(s.accountId, `${run}-route-a@x.test`);
  const gone = await makeConnection(s.accountId, `${run}-route-b@x.test`);
  const waiting = await makeConnection(s.accountId, `${run}-route-c@x.test`);

  const { queue } = fakeEnqueue();
  setEmailQueue(queue);
  const keyA = `manual-${active.id}-1`;
  const keyW = `manual-${waiting.id}-1`;
  await queue.add("process-user-emails", dataFor(active.id, s.accountId), { jobId: keyA });
  await queue.add("process-user-emails", dataFor(waiting.id, s.accountId), { jobId: keyW });
  await runJobRepo.claim(keyA, active.workspaceId);
  await runJobRepo.progress(active.id, { stage: "classifying", fetched: 12, processed: 7 });
  await connectionRepo.setCurrentJobId(active.id, keyA);
  await connectionRepo.setCurrentJobId(waiting.id, keyW);
  await connectionRepo.setCurrentJobId(gone.id, `manual-${gone.id}-never-queued`);

  const r = await s.c.get("/api/email/job-status");
  assert.equal(r.status, 200);
  const byConn = Object.fromEntries(r.json.jobs.map((j: any) => [j.connectionId, j]));
  assert.deepEqual(byConn[active.id], {
    connectionId: active.id,
    status: "active",
    progress: 0,
    stage: "classifying",
    fetched: 12,
    processed: 7,
  });
  assert.deepEqual(byConn[waiting.id], { connectionId: waiting.id, status: "waiting", progress: 0, fetched: 0, processed: 0 });
  assert.deepEqual(byConn[gone.id], { connectionId: gone.id, status: "idle", progress: 0 });
});

test("runJobs: deleting a connection deletes its runs", async () => {
  const { account, conn } = await fresh();
  const { queue } = fakeEnqueue();
  const keys = [`del-1-${conn.id}`, `del-2-${conn.id}`];
  for (const k of keys) await queue.add("process-user-emails", dataFor(conn.id, account.id), { jobId: k });
  await runJobRepo.claim(keys[0], conn.workspaceId);
  assert.equal(await prisma.runJob.count({ where: { connectionId: conn.id } }), 2);
  assert.equal(await connectionRepo.remove(account.id, conn.id), true);
  assert.equal(await prisma.runJob.count({ where: { connectionId: conn.id } }), 0);
});

test("runJobs: prune keeps the newest 50 finished runs per connection", async () => {
  const { conn } = await fresh();
  const other = await fresh();
  const make = async (c: { id: string; workspaceId: string }, tag: string, i: number, state: "completed" | "failed" | "waiting" | "active") => {
    const jobKey = `prune-${tag}-${i}-${c.id}`;
    await runJobRepo.create(c.id, c.workspaceId, { jobKey, kind: "free", payload: {} });
    // Spread the creation times so "newest" is well defined.
    await prisma.runJob.updateMany({ where: { jobKey }, data: { state, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) } });
    return jobKey;
  };
  for (let i = 0; i < 55; i++) await make(conn, i % 2 ? "f" : "c", i, i % 2 ? "failed" : "completed");
  const keepWaiting = await make(conn, "w", 1, "waiting");
  const keepActive = await make(conn, "a", 2, "active");
  for (let i = 0; i < 3; i++) await make(other.conn, "o", i, "completed");

  await runJobRepo.prune(conn.id);
  const left = await prisma.runJob.findMany({ where: { connectionId: conn.id }, orderBy: { createdAt: "asc" } });
  const finished = left.filter((r) => r.state === "completed" || r.state === "failed");
  assert.equal(finished.length, 50);
  // The five oldest (i = 0..4) are gone, the newest (i = 5..54) stay.
  assert.ok(finished.every((r) => Number(r.jobKey.split("-")[2]) >= 5));
  assert.ok(left.some((r) => r.jobKey === keepWaiting));
  assert.ok(left.some((r) => r.jobKey === keepActive));
  assert.equal(await prisma.runJob.count({ where: { connectionId: other.conn.id } }), 3, "another connection's runs are untouched");

  await runJobRepo.prune(conn.id, 10);
  assert.equal(await prisma.runJob.count({ where: { connectionId: conn.id, state: { in: ["completed", "failed"] } } }), 10);
});

test("runJobs: getEmailQueue throws QueueNotBound until a queue is set", () => {
  setEmailQueue(null);
  assert.throws(() => getEmailQueue(), (e: unknown) => e instanceof QueueNotBound);
  const { queue } = fakeEnqueue();
  setEmailQueue(queue);
  assert.equal(getEmailQueue(), queue);
  setEmailQueue(null);
});
