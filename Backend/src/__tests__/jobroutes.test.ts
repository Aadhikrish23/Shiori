import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { prisma } from "../db/prisma";
import { createApp } from "../app";
import * as connectionRepo from "../repositories/connectionRepo";
import { setEmailQueue, removeQueuedJobsFor } from "../queue/emailQueue";
import { setMailTransport } from "../services/mailer";
import { setGoogleConnectClient, setOnConnectionRemoved } from "../services/connectionService";
import {
  FakeQueue,
  cleanupAccounts,
  captureMail,
  listen,
  makeConnection,
  newRun,
  signIn,
} from "./helpers/fakes";

// The routes that start, watch and cancel jobs and the schedule routes, on the real app with a fake
// queue (no Redis) and the real local Postgres. Accounts created here are deleted afterwards.
const run = newRun("r");
const accounts: string[] = [];
const servers: Server[] = [];
let base = "";
let queue = new FakeQueue();

const ready = (async () => {
  const { app } = createApp({ legacyRoutes: false, rateLimit: false });
  const server = (await import("node:http")).createServer(app);
  servers.push(server);
  base = await listen(server);
})();

beforeEach(() => {
  captureMail();
  queue = new FakeQueue();
  setEmailQueue(queue);
});

after(async () => {
  setEmailQueue(null);
  setMailTransport(null);
  setGoogleConnectClient(null);
  setOnConnectionRemoved(null);
  for (const s of servers) s.close();
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

let n = 0;
const user = async () => {
  await ready;
  const s = await signIn(() => base, `${run}-${n++}@test.local`);
  accounts.push(s.accountId);
  return s;
};

const NOT_FOUND = { message: "Not found" };
const FOREIGN_ID = "11111111-2222-4333-8444-555555555555";

test("job routes need a session", async () => {
  await ready;
  const { Client } = await import("./helpers/fakes");
  const c = new Client(() => base);
  for (const [m, p] of [
    ["POST", "/api/email/process-user"],
    ["POST", "/api/email/process-custom"],
    ["POST", "/api/email/process-bulk"],
    ["GET", "/api/email/job-status"],
    ["POST", "/api/email/cancel-job"],
    ["GET", `/api/schedule/${FOREIGN_ID}`],
    ["PUT", `/api/schedule/${FOREIGN_ID}`],
  ]) {
    assert.equal((await c.call(m, p, m === "GET" ? undefined : {})).status, 401, `${m} ${p}`);
  }
  assert.equal(queue.jobs.length, 0);
});

// ---------------------------------------------------------------- process-*

test("process-user: default is every active connection, one job each, and each remembers its job", async () => {
  const { c, accountId } = await user();
  const a = await makeConnection(accountId, `${run}-a1@x.test`);
  const b = await makeConnection(accountId, `${run}-a2@x.test`);
  const broken = await makeConnection(accountId, `${run}-a3@x.test`);
  await connectionRepo.markNeedsReconnect(broken.id);

  const r = await c.post("/api/email/process-user");
  assert.equal(r.status, 200);
  assert.equal(queue.jobs.length, 2);
  assert.deepEqual(
    queue.jobs.map((j) => j.data.connectionId).sort(),
    [a.id, b.id].sort(),
  );
  for (const j of queue.jobs) {
    assert.equal(j.data.accountId, accountId);
    assert.equal(j.data.jobType, "free");
    assert.match(j.id!, /^manual-/);
    assert.ok(j.data.traceId);
  }
  assert.deepEqual(r.json.skipped, [broken.id]);
  assert.equal((await connectionRepo.findById(a.id))!.currentJobId, queue.jobs.find((j) => j.data.connectionId === a.id)!.id);
  assert.equal((await connectionRepo.findById(broken.id))!.currentJobId, null);
});

test("process-user: connectionIds picks some of the caller's connections", async () => {
  const { c, accountId } = await user();
  const a = await makeConnection(accountId, `${run}-b1@x.test`);
  await makeConnection(accountId, `${run}-b2@x.test`);
  const r = await c.post("/api/email/process-user", { connectionIds: [a.id, a.id] });
  assert.equal(r.status, 200);
  assert.deepEqual(queue.jobs.map((j) => j.data.connectionId), [a.id]);
});

test("process-user: the same connection id in another letter case queues one job", async () => {
  const { c, accountId } = await user();
  const a = await makeConnection(accountId, `${run}-b3@x.test`);
  const r = await c.post("/api/email/process-user", { connectionIds: [a.id, a.id.toUpperCase()] });
  assert.equal(r.status, 200);
  assert.deepEqual(queue.jobs.map((j) => j.data.connectionId), [a.id]);
  assert.equal(r.json.jobs.length, 1);
});

test("process: another account's, unknown or malformed connection id is the same 404 and queues nothing", async () => {
  const mine = await user();
  const other = await user();
  const m = await makeConnection(mine.accountId, `${run}-c1@x.test`);
  const theirs = await makeConnection(other.accountId, `${run}-c2@x.test`);

  for (const path of ["process-user", "process-custom", "process-bulk"]) {
    const body = { startDate: "2026-12-01", endDate: "2026-12-02" };
    const foreign = await mine.c.post(`/api/email/${path}`, { ...body, connectionIds: [m.id, theirs.id] });
    const unknown = await mine.c.post(`/api/email/${path}`, { ...body, connectionIds: [FOREIGN_ID] });
    const malformed = await mine.c.post(`/api/email/${path}`, { ...body, connectionIds: ["not-an-id"] });
    for (const r of [foreign, unknown, malformed]) {
      assert.equal(r.status, 404, path);
      assert.deepEqual(r.json, NOT_FOUND, path);
    }
    assert.equal(foreign.text, unknown.text);
    assert.equal(unknown.text, malformed.text);
  }
  assert.equal(queue.jobs.length, 0, "not even the caller's own connection in a mixed list was queued");
  assert.equal((await connectionRepo.findById(theirs.id))!.currentJobId, null);
});

test("process: no connected mailbox is a 400", async () => {
  const { c, accountId } = await user();
  for (const path of ["process-user", "process-custom", "process-bulk"]) {
    const r = await c.post(`/api/email/${path}`, { startDate: "2026-12-01", endDate: "2026-12-02" });
    assert.equal(r.status, 400, path);
    assert.deepEqual(r.json, { message: "No connected mailbox" });
  }
  // only a mailbox that needs reconnecting counts as none too
  const broken = await makeConnection(accountId, `${run}-d1@x.test`);
  await connectionRepo.markNeedsReconnect(broken.id);
  assert.equal((await c.post("/api/email/process-user")).status, 400);
  assert.equal((await c.post("/api/email/process-user", { connectionIds: [] })).status, 400);
  assert.equal(queue.jobs.length, 0);
});

test("process-custom: window, flags and priority reach the job; bad ranges are refused", async () => {
  const { c, accountId } = await user();
  const a = await makeConnection(accountId, `${run}-e1@x.test`);

  assert.equal((await c.post("/api/email/process-custom", {})).status, 400);
  assert.equal((await c.post("/api/email/process-custom", { startDate: "nope", endDate: "2026-12-02" })).status, 400);
  assert.equal((await c.post("/api/email/process-custom", { startDate: "2026-12-03", endDate: "2026-12-02" })).status, 400);
  assert.equal(queue.jobs.length, 0);

  const r = await c.post("/api/email/process-custom", {
    startDate: "2026-12-01T00:00:00.000Z",
    endDate: "2026-12-02T00:00:00.000Z",
    includeProcessed: true,
  });
  assert.equal(r.status, 200);
  const job = queue.jobs[0];
  assert.equal(job.data.connectionId, a.id);
  assert.equal(job.data.startTime, "2026-12-01T00:00:00.000Z");
  assert.equal(job.data.includeProcessed, true);
  assert.equal(job.opts.priority, 2);
});

test("process-bulk: one job per connection, low priority, and a second bulk run for the same connection is refused", async () => {
  const { c, accountId } = await user();
  const a = await makeConnection(accountId, `${run}-f1@x.test`);
  const b = await makeConnection(accountId, `${run}-f2@x.test`);

  const first = await c.post("/api/email/process-bulk", { connectionIds: [a.id] });
  assert.equal(first.status, 200);
  assert.equal(queue.jobs.length, 1);
  assert.equal(queue.jobs[0].data.jobType, "bulk");
  assert.match(queue.jobs[0].id!, /^bulk-/);
  assert.equal(queue.jobs[0].opts.priority, 5);

  // waiting, prioritized, active, delayed (retry backoff) and paused all count as running
  for (const state of ["waiting", "prioritized", "active", "delayed", "paused"]) {
    queue.jobs[0].state = state;
    const again = await c.post("/api/email/process-bulk", { connectionIds: [a.id] });
    assert.equal(again.status, 400, state);
    assert.equal(again.json.message, "Bulk processing already running. Try later.");
  }
  // a request that includes it is refused as a whole; nothing new is queued for the free one
  const mixed = await c.post("/api/email/process-bulk");
  assert.equal(mixed.status, 400);
  assert.equal(queue.jobs.length, 1);

  // another connection is independent, and a finished job no longer blocks
  assert.equal((await c.post("/api/email/process-bulk", { connectionIds: [b.id] })).status, 200);
  queue.jobs[0].state = "completed";
  assert.equal((await c.post("/api/email/process-bulk", { connectionIds: [a.id] })).status, 200);
});

test("process-bulk: another account's bulk job does not block mine", async () => {
  const mine = await user();
  const other = await user();
  await makeConnection(mine.accountId, `${run}-g1@x.test`);
  await makeConnection(other.accountId, `${run}-g2@x.test`);
  assert.equal((await other.c.post("/api/email/process-bulk")).status, 200);
  assert.equal((await mine.c.post("/api/email/process-bulk")).status, 200);
  assert.equal(queue.jobs.length, 2);
});

// ---------------------------------------------------------------- job-status / cancel-job

test("job-status: lists only the caller's connections that have a job", async () => {
  const mine = await user();
  const other = await user();
  const a = await makeConnection(mine.accountId, `${run}-h1@x.test`);
  const idle = await makeConnection(mine.accountId, `${run}-h2@x.test`);
  const theirs = await makeConnection(other.accountId, `${run}-h3@x.test`);

  assert.deepEqual((await mine.c.get("/api/email/job-status")).json, { jobs: [] });

  await mine.c.post("/api/email/process-user", { connectionIds: [a.id] });
  await other.c.post("/api/email/process-user", { connectionIds: [theirs.id] });
  const job = queue.jobs.find((j) => j.data.connectionId === a.id)!;
  job.state = "active";
  job.progress = 40;

  const r = await mine.c.get("/api/email/job-status");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { jobs: [{ connectionId: a.id, status: "active", progress: 40 }] });
  assert.ok(!r.text.includes(theirs.id));
  assert.ok(!r.text.includes(idle.id));

  // a remembered job id whose job is gone shows as idle
  queue.jobs = [];
  assert.deepEqual((await mine.c.get("/api/email/job-status")).json, {
    jobs: [{ connectionId: a.id, status: "idle", progress: 0 }],
  });
});

test("cancel-job: foreign, unknown, malformed and missing ids are the same 404; own job is removed", async () => {
  const mine = await user();
  const other = await user();
  const a = await makeConnection(mine.accountId, `${run}-i1@x.test`);
  const theirs = await makeConnection(other.accountId, `${run}-i2@x.test`);
  await other.c.post("/api/email/process-user", { connectionIds: [theirs.id] });

  for (const body of [{ connectionId: theirs.id }, { connectionId: FOREIGN_ID }, { connectionId: "x" }, {}, { connectionId: 5 }]) {
    const r = await mine.c.post("/api/email/cancel-job", body);
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, NOT_FOUND);
  }
  assert.equal(queue.jobs.length, 1, "the other account's job is untouched");
  assert.ok((await connectionRepo.findById(theirs.id))!.currentJobId);

  assert.equal((await mine.c.post("/api/email/cancel-job", { connectionId: a.id })).status, 400); // nothing to cancel

  await mine.c.post("/api/email/process-user", { connectionIds: [a.id] });
  assert.equal(queue.jobs.length, 2);
  const done = await mine.c.post("/api/email/cancel-job", { connectionId: a.id });
  assert.equal(done.status, 200);
  assert.equal(queue.jobs.length, 1);
  assert.equal((await connectionRepo.findById(a.id))!.currentJobId, null);
});

test("cancel-job: a job that is already running cannot be removed (409) and stays recorded", async () => {
  const { c, accountId } = await user();
  const a = await makeConnection(accountId, `${run}-j1@x.test`);
  await c.post("/api/email/process-user", { connectionIds: [a.id] });
  queue.jobs[0].state = "active";
  const r = await c.post("/api/email/cancel-job", { connectionId: a.id });
  assert.equal(r.status, 409);
  assert.ok((await connectionRepo.findById(a.id))!.currentJobId);
});

// ---------------------------------------------------------------- queued jobs of a deleted connection

test("removeQueuedJobsFor drops queued jobs of that connection only and leaves running ones", async () => {
  const { accountId } = await user();
  const a = await makeConnection(accountId, `${run}-k1@x.test`);
  const b = await makeConnection(accountId, `${run}-k2@x.test`);
  await queue.add("process-user-emails", { connectionId: a.id }, { jobId: "wa" });
  await queue.add("process-user-emails", { connectionId: a.id }, { jobId: "pa" });
  await queue.add("process-user-emails", { connectionId: a.id }, { jobId: "aa" });
  await queue.add("process-user-emails", { connectionId: b.id }, { jobId: "wb" });
  queue.jobs.find((j) => j.id === "pa")!.state = "prioritized";
  queue.jobs.find((j) => j.id === "aa")!.state = "active";

  assert.equal(await removeQueuedJobsFor(a.id, queue), 2);
  assert.deepEqual(queue.jobs.map((j) => j.id).sort(), ["aa", "wb"]);
});

test("deleting a connection (with the server's hook) clears its queued jobs and keeps the others", async () => {
  const { c, accountId } = await user();
  const a = await makeConnection(accountId, `${run}-k3@x.test`);
  const b = await makeConnection(accountId, `${run}-k4@x.test`);
  await c.post("/api/email/process-user");
  assert.equal(queue.jobs.length, 2);

  // the same wiring as server.ts, with Google's revoke stubbed out
  setGoogleConnectClient({ exchangeCode: async () => { throw new Error("unused"); }, revoke: async () => {} });
  setOnConnectionRemoved(async (connectionId) => {
    await removeQueuedJobsFor(connectionId);
  });
  assert.equal((await c.call("DELETE", `/api/connections/${a.id}`)).status, 204);
  assert.deepEqual(queue.jobs.map((j) => j.data.connectionId), [b.id]);
});

test("process: more than 20 connectionIds is a 400; all-need-reconnect names the skipped ones", async () => {
  const { c, accountId } = await user();
  const ids = Array.from({ length: 21 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  for (const path of ["process-user", "process-custom", "process-bulk"]) {
    const r = await c.post(`/api/email/${path}`, { connectionIds: ids, startDate: "2026-12-01", endDate: "2026-12-02" });
    assert.equal(r.status, 400, path);
    assert.match(r.json.message, /At most 20/);
  }
  const twenty = await c.post("/api/email/process-user", { connectionIds: ids.slice(0, 20) });
  assert.equal(twenty.status, 404, "20 is allowed through to the ownership check");

  const x = await makeConnection(accountId, `${run}-n1@x.test`);
  const y = await makeConnection(accountId, `${run}-n2@x.test`);
  await connectionRepo.markNeedsReconnect(x.id);
  await connectionRepo.markNeedsReconnect(y.id);
  const named = await c.post("/api/email/process-user", { connectionIds: [x.id, y.id] });
  assert.equal(named.status, 400);
  assert.equal(named.json.message, "No connected mailbox");
  assert.deepEqual([...named.json.skipped].sort(), [x.id, y.id].sort());
  assert.equal(queue.jobs.length, 0);
});

// ---------------------------------------------------------------- schedule

test("schedule: GET and PUT work per connection and PUT saves only whitelisted fields", async () => {
  const { c, accountId } = await user();
  const a = await makeConnection(accountId, `${run}-l1@x.test`);

  const got = await c.get(`/api/schedule/${a.id}`);
  assert.equal(got.status, 200);
  assert.deepEqual(got.json, JSON.parse(JSON.stringify(connectionRepo.toScheduleView((await connectionRepo.findById(a.id))!))));
  assert.equal(got.json.enabled, false);
  assert.equal(got.json.type, "interval");

  const put = await c.put(`/api/schedule/${a.id}`, {
    enabled: true,
    type: "daily",
    intervalMinutes: 15,
    dailyInterval: 2,
    dailyTime: "08:30",
    // none of these may be writable
    isRunning: true,
    runningType: "cron",
    lastScheduledRunAt: "2000-01-01T00:00:00.000Z",
    lastProcessedCount: 99,
    accountId: FOREIGN_ID,
    status: "needs_reconnect",
    address: "evil@x.test",
    currentJobId: "z",
  });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json, { message: "Schedule saved" });

  const after = (await connectionRepo.findById(a.id))!;
  assert.equal(after.scheduleEnabled, true);
  assert.equal(after.scheduleType, "daily");
  assert.equal(after.intervalMinutes, 15);
  assert.equal(after.dailyInterval, 2);
  assert.equal(after.dailyTime, "08:30");
  assert.equal(after.isRunning, false);
  assert.equal(after.runningType, null);
  assert.equal(after.lastScheduledRunAt, null);
  assert.equal(after.lastProcessedCount, 0);
  assert.equal(after.accountId, accountId);
  assert.equal(after.status, "active");
  assert.equal(after.address, `${run}-l1@x.test`);
  assert.equal(after.currentJobId, null);

  assert.equal((await c.get(`/api/schedule/${a.id}`)).json.type, "daily");
});

test("schedule: another account's, unknown and malformed connection ids give identical 404 bodies and change nothing", async () => {
  const mine = await user();
  const other = await user();
  const theirs = await makeConnection(other.accountId, `${run}-m1@x.test`);

  const reads = [theirs.id, FOREIGN_ID, "not-a-uuid", "undefined"].map((id) => mine.c.get(`/api/schedule/${id}`));
  const writes = [theirs.id, FOREIGN_ID, "not-a-uuid"].map((id) => mine.c.put(`/api/schedule/${id}`, { enabled: true, type: "daily" }));
  for (const r of await Promise.all([...reads, ...writes])) {
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, NOT_FOUND);
  }
  const after = (await connectionRepo.findById(theirs.id))!;
  assert.equal(after.scheduleEnabled, false);
  assert.equal(after.scheduleType, "interval");

  // the old account-wide routes are gone
  assert.equal((await mine.c.get("/api/schedule")).status, 404);
  assert.equal((await mine.c.put("/api/schedule", { enabled: true })).status, 404);
});

test("schedule PUT: out-of-range or wrongly typed values are a 400 and change nothing; valid values save", async () => {
  const { c, accountId } = await user();
  const a = await makeConnection(accountId, `${run}-o1@x.test`);

  const bad: Record<string, unknown>[] = [
    { intervalMinutes: 0 },
    { intervalMinutes: -5 },
    { intervalMinutes: 1e9 },
    { intervalMinutes: 10081 },
    { intervalMinutes: "abc" },
    { intervalMinutes: 2.5 },
    { intervalMinutes: null },
    { dailyInterval: 0 },
    { dailyInterval: 366 },
    { dailyInterval: "1" },
    { dailyTime: "25:00" },
    { dailyTime: "9:30" },
    { dailyTime: "09:60" },
    { dailyTime: 930 },
    { type: "weekly" },
    { type: 5 },
    { enabled: "yes" },
    { enabled: 1 },
    // one bad field spoils the whole request
    { enabled: true, intervalMinutes: 0 },
  ];
  for (const body of bad) {
    const r = await c.put(`/api/schedule/${a.id}`, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(typeof r.json.message, "string");
  }
  const untouched = (await connectionRepo.findById(a.id))!;
  assert.equal(untouched.scheduleEnabled, false);
  assert.equal(untouched.intervalMinutes, 5);

  for (const body of [[], [1, 2]]) {
    assert.equal((await c.put(`/api/schedule/${a.id}`, body)).status, 400);
  }

  const ok = await c.put(`/api/schedule/${a.id}`, {
    enabled: true,
    type: "interval",
    intervalMinutes: 10080,
    dailyInterval: 365,
    dailyTime: "23:59",
    unknownField: "ignored",
  });
  assert.equal(ok.status, 200);
  const saved = (await connectionRepo.findById(a.id))!;
  assert.equal(saved.intervalMinutes, 10080);
  assert.equal(saved.dailyInterval, 365);
  assert.equal(saved.dailyTime, "23:59");
  assert.equal(saved.scheduleEnabled, true);

  assert.equal((await c.put(`/api/schedule/${a.id}`, { intervalMinutes: 1, dailyInterval: 1, dailyTime: "00:00" })).status, 200);
  assert.equal((await c.put(`/api/schedule/${a.id}`, {})).status, 200);
});
