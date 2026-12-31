import { test, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import IORedis from "ioredis";
import pg from "pg";
import cron from "node-cron";
import { prisma } from "../db/prisma";
import { createModule } from "../hina";
import { createModule as createModuleDirect } from "../module/createModule";
import { DbNotBound, schemaName } from "../module/db";
import { RuntimeNotBound, bindRuntime, runtime } from "../module/runtime";
import { QueueNotBound, getEmailQueue } from "../queue/emailQueue";
import { RunJobsQueue } from "../queue/runJobsQueue";
import { publish, setPublisher } from "../queue/publish";
import * as runJobRepo from "../repositories/runJobRepo";
import * as connectionRepo from "../repositories/connectionRepo";
import { PROCESS_JOB, TICK_JOB, runProcessJob } from "../jobs/registerJobs";
import type { Timers } from "../jobs/registerJobs";
import express from "express";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { createServer } from "node:http";
import * as replyLimits from "../module/replyLimits";
import { errorHandler } from "../middlewares/errorHandler";
import type { AuthRequest } from "../types/express";
import { processEmailsJob } from "../jobs/processEmailsJob";
import { routeJob } from "../queue/worker";
import { AiUnavailable } from "../services/aiErrors";
import { classifyEmailsBatch } from "../services/aiService";
import { FakeProvider, cleanupAccounts, listen, makeAccount, makeConnection, makeLabel, msg, newRun } from "./helpers/fakes";
import { rebindBootstrap } from "./helpers/bootstrap";
import { testContext } from "./helpers/ctx";

const TOOL_NAMES = [
  "shiori.apply_label",
  "shiori.archive_message",
  "shiori.create_draft",
  "shiori.list_inbox_summary",
  "shiori.search_messages",
  "shiori.suggest_reply",
];

// createModule over the dev database with a context built from explicit values: no Redis, no BullMQ, no timers.
const run = newRun("cm");
const accounts: string[] = [];
let n = 0;

afterEach(() => {
  mock.restoreAll();
  rebindBootstrap();
  setPublisher(null);
});

after(async () => {
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

const up = async (config?: Record<string, string | undefined>) => {
  const t = testContext({ config });
  const mod = await createModule(t.ctx);
  return { ...t, mod, down: async () => { await mod.onShutdown(); await t.standaloneDb.close(); } };
};

test("hina.ts exports the same createModule as module/createModule.ts", () => {
  assert.equal(createModule, createModuleDirect);
});

test("createModule: returns router, tools, health, onShutdown and binds db, runtime and queue", async () => {
  const m = await up();
  try {
    assert.equal(typeof m.mod.router, "function");
    // B9 fills the tools in (this line said {} until then); tools.test.ts pins the exact names and behaviour.
    assert.deepEqual(Object.keys(m.mod.tools).sort(), TOOL_NAMES);
    assert.equal(typeof m.mod.health, "function");
    assert.equal(typeof m.mod.onShutdown, "function");

    assert.equal(schemaName(), m.ctx.db.schema);
    assert.equal(runtime().settings.cryptoSecret, m.ctx.config.CRYPTO_SECRET);
    assert.equal(runtime().logger, m.logger);
    assert.ok(getEmailQueue() instanceof RunJobsQueue);

    // The job runner is told what to run; nothing is started.
    assert.deepEqual([...m.jobs.handlers.keys()], [PROCESS_JOB]);
    assert.deepEqual(m.jobs.schedules.map((s) => [s.name, s.cron]), [[TICK_JOB, "* * * * *"]]);
    assert.equal(m.jobs.started, 0);
  } finally {
    await m.down();
  }
});

test("createModule: no module-level state survives onShutdown", async () => {
  const m = await up();
  const published: string[] = [];
  setPublisher(async (channel) => void published.push(channel));
  await m.mod.onShutdown();
  try {
    assert.throws(() => schemaName(), DbNotBound);
    assert.throws(() => runtime(), RuntimeNotBound);
    assert.throws(() => getEmailQueue(), QueueNotBound);
    await publish("job-progress", { accountId: "x" });
    assert.deepEqual(published, [], "the publisher is back to the no-op");
  } finally {
    await m.standaloneDb.close();
  }
  // A second module can be created and shut down in the same process.
  const again = await up();
  assert.ok(getEmailQueue() instanceof RunJobsQueue);
  await again.down();
  assert.throws(() => getEmailQueue(), QueueNotBound);
});

test("createModule: never constructs a BullMQ Queue, Worker, IORedis or node-cron task", async () => {
  // BullMQ's Queue and Worker open their connection by constructing an IORedis (which connects at once).
  const connects = mock.method(IORedis.prototype, "connect");
  const schedules = mock.method(cron, "schedule");
  const m = await up();
  try {
    await m.mod.health();
    assert.equal(connects.mock.callCount(), 0);
    assert.equal(schedules.mock.callCount(), 0);
    assert.equal(m.jobs.enqueued.length, 0);
  } finally {
    await m.down();
  }
});

test("createModule: a failure after the first binding unbinds everything and ends the pool", async () => {
  const t = testContext();
  let pool: pg.Pool | undefined;
  const createPool = t.ctx.db.createPool.bind(t.ctx.db);
  const ctx = {
    ...t.ctx,
    db: { ...t.ctx.db, createPool: (<P,>(C: new (config: Record<string, unknown>) => P) => (pool = createPool(C) as unknown as pg.Pool) as unknown as P) as typeof t.ctx.db.createPool, forEachWorkspace: t.ctx.db.forEachWorkspace, withWorkspace: t.ctx.db.withWorkspace },
    jobs: {
      ...t.jobs,
      handle: () => {
        throw new Error("registerJobs broke");
      },
    },
  };
  try {
    const published: string[] = [];
    setPublisher(async (channel) => void published.push(channel));
    await assert.rejects(async () => createModule(ctx), /registerJobs broke/);
    assert.throws(() => schemaName(), DbNotBound);
    assert.throws(() => runtime(), RuntimeNotBound);
    assert.throws(() => getEmailQueue(), QueueNotBound);
    await publish("x", {});
    assert.deepEqual(published, [], "the publisher is back to the no-op");
    assert.ok(pool, "the module asked for its pool");
    assert.equal((pool as pg.Pool & { ended: boolean }).ended, true, "the pool it took is ended");
  } finally {
    await t.standaloneDb.close();
  }
});

test("createModule: health is ok true with the db up and ok false after the pool is closed", async () => {
  const m = await up();
  try {
    assert.deepEqual(await m.mod.health(), { ok: true, details: { ai: "not_configured" } });
    await m.standaloneDb.close();
    assert.deepEqual(await m.mod.health(), { ok: false });
  } finally {
    await m.mod.onShutdown();
  }
});

test("createModule: a ctx with no AI_SERVICE_URL reports ai not_configured and classification jobs end failed (not a crash)", async () => {
  const none = await up();
  try {
    assert.equal((await none.mod.health()).details?.ai, "not_configured");
    await assert.rejects(classifyEmailsBatch({ emails: [], labels: [] } as never), AiUnavailable);

    // A run whose classification cannot reach the AI service: three tries, then failed, and runProcessJob does not throw.
    const account = await makeAccount();
    accounts.push(account.id);
    const conn = await makeConnection(account.id, `${run}-${n++}@x.test`);
    await makeLabel(account.id, "work", ["project"]);
    const provider = new FakeProvider([[msg("m1")]]);
    const handle: typeof routeJob = (job, o) =>
      routeJob(job, { ...o, process: (params, j, h) => processEmailsJob(params, j, { ...h, providerFor: async () => provider }) });

    const queue = getEmailQueue();
    const { id: jobKey } = await queue.add(PROCESS_JOB, { connectionId: conn.id, accountId: account.id, jobType: "free" });
    assert.equal(none.jobs.enqueued.length, 1);
    const p = { jobKey: jobKey!, connectionId: conn.id, workspaceId: conn.workspaceId };
    for (let attempt = 1; attempt <= 2; attempt++) {
      await assert.rejects(runProcessJob(p, { db: none.ctx.db, connected: none.ctx.connected, handle, heartbeatMs: 60_000 }), AiUnavailable);
      assert.equal((await runJobRepo.find(jobKey!))!.state, "waiting");
    }
    await runProcessJob(p, { db: none.ctx.db, connected: none.ctx.connected, handle, heartbeatMs: 60_000 });
    const row = (await runJobRepo.find(jobKey!))!;
    assert.equal(row.state, "failed");
    assert.equal(row.errorCode, "job_failed");
    assert.ok(await connectionRepo.findById(conn.id), "the connection is untouched");
  } finally {
    await none.down();
  }

  const set = await up({ AI_SERVICE_URL: "http://127.0.0.1:9" });
  try {
    assert.equal((await set.mod.health()).details?.ai, "configured");
  } finally {
    await set.down();
  }
});

test("createModule: onShutdown stops every run timer, and a heartbeat tick after it is silent (no unhandled rejection)", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => void unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  const m = await up();
  try {
    const account = await makeAccount();
    accounts.push(account.id);
    const conn = await makeConnection(account.id, `${run}-${n++}@x.test`);
    const queue = getEmailQueue();
    const { id: jobKey } = await queue.add(PROCESS_JOB, { connectionId: conn.id, accountId: account.id, jobType: "free" });

    const live = new Set<unknown>();
    const ticks: (() => void)[] = [];
    const timers: Timers = {
      set: (fn) => {
        const h = {};
        ticks.push(fn);
        live.add(h);
        return h;
      },
      clear: (h) => void live.delete(h),
      after: () => {
        const h = {};
        live.add(h);
        return h;
      },
      cancel: (h) => void live.delete(h),
    };
    let release!: () => void;
    const gate: typeof routeJob = () => new Promise((resolve) => (release = () => resolve(undefined)));
    const p = { jobKey: jobKey!, connectionId: conn.id, workspaceId: conn.workspaceId };
    const running = runProcessJob(p, { db: m.ctx.db, connected: m.ctx.connected, handle: gate, timers, heartbeatMs: 5 });
    for (let i = 0; i < 1000 && live.size < 2; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(ticks.length, 1, "the run started its heartbeat");
    assert.equal(live.size, 2, "heartbeat and time limit are live");

    await m.mod.onShutdown();
    assert.equal(live.size, 0, "no timer is left");
    ticks[0]!(); // a tick that was already due fires into an unbound runtime and database
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));

    release();
    await running.catch(() => {}); // the run itself may fail: the module it ran in is gone
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    await m.standaloneDb.close();
  }
});

// The module's router in a bare express app, the way the host mounts it: the host's identity middleware sets req.user from
// a header (here), the module's own authenticated step turns it into the account.
const mounted = async (m: { mod: { router: unknown } }) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const [workspaceId, id] = String(req.headers["x-who"] ?? "").split("/");
    if (id) (req as AuthRequest).user = { id, workspaceId, email: null, displayName: null, plan: "free" } as never;
    next();
  });
  app.use(m.mod.router as never);
  app.use(errorHandler);
  const server: Server = createServer(app);
  const base = await listen(server);
  return { base, close: () => void server.close() };
};

test("createModule: the module limits suggest-reply per user (21st is 429), not other users, and forgets on shutdown", async () => {
  const reset = mock.fn();
  const real = replyLimits.createReplyLimits;
  mock.method(replyLimits, "createReplyLimits", () => {
    const r = real();
    return { ...r, reset: () => (reset(), r.reset()) };
  });
  const m = await up();
  const h = await mounted(m);
  try {
    const ws = randomUUID();
    const alice = `${ws}/${randomUUID()}`;
    const bob = `${ws}/${randomUUID()}`;
    accounts.push(alice.split("/")[1]!, bob.split("/")[1]!);
    const foreign = `/api/email/${randomUUID()}/${randomUUID()}`;
    const call = (who: string, path: string) => fetch(h.base + foreign + path, { method: "POST", headers: { "x-who": who, "content-type": "application/json" }, body: "{}" });

    for (let i = 1; i <= 20; i++) assert.equal((await call(alice, "/suggest-reply")).status, 404, `request ${i} reaches the route`);
    const over = await call(alice, "/suggest-reply");
    assert.equal(over.status, 429);
    assert.deepEqual(await over.json(), { message: "Too many reply requests. Try again in a few minutes.", code: "rate_limited" });
    assert.ok(Number(over.headers.get("retry-after")) >= 1);
    assert.equal(over.headers.get("ratelimit-policy"), "20;w=600");
    assert.equal((await call(bob, "/suggest-reply")).status, 404, "another user of the workspace is unaffected");
    assert.equal((await call(alice, "/reply-draft")).status, 404, "drafts have their own count");
    assert.equal((await fetch(h.base + foreign + "/suggest-reply", { method: "POST" })).status, 401, "no identity: refused before any count");
  } finally {
    h.close();
    await m.mod.onShutdown();
    await m.standaloneDb.close();
  }
  assert.equal(reset.mock.callCount(), 1, "shutdown forgets every count");
});

test("replyLimits: counted per workspace/user pair on the module's clock, a window expires", () => {
  const limits = replyLimits.createReplyLimits();
  let now = new Date("2026-01-01T00:00:00Z");
  bindRuntime({ ...runtime(), now: () => now });
  const req = (workspaceId: string, id: string) => ({ user: { id, workspaceId } }) as never;
  const status: number[] = [];
  const res = () => {
    const r: any = { headers: {}, setHeader: (k: string, v: string) => ((r.headers[k] = v), r), status: (c: number) => ((status.push(c), r)), json: () => r };
    return r;
  };
  const hit = (workspaceId: string, id: string) => {
    let passed = false;
    limits.suggestLimiter(req(workspaceId, id), res(), () => (passed = true));
    return passed;
  };
  for (let i = 0; i < 20; i++) assert.ok(hit("w1", "u1"));
  assert.equal(hit("w1", "u1"), false);
  assert.ok(hit("w2", "u1"), "the same user id in another workspace has its own count");
  assert.ok(hit("w1", "u2"));
  now = new Date(now.getTime() + 10 * 60 * 1000 + 1);
  assert.ok(hit("w1", "u1"), "the window has passed");
  let drafts = 0;
  for (let i = 0; i < 60; i++) limits.draftLimiter(req("w1", "u1"), res(), () => drafts++);
  assert.equal(drafts, 60);
  let draftPassed = false;
  limits.draftLimiter(req("w1", "u1"), res(), () => (draftPassed = true));
  assert.equal(draftPassed, false, "60 drafts per window");
  limits.reset();
  assert.ok(hit("w1", "u1") && draftPassed === false);
});

// Without ctx.connected the module would read the mail of accounts that disconnected it, so it refuses to start.
test("createModule: a host that cannot say who is connected is refused", async () => {
  const t = testContext();
  try {
    await assert.rejects(async () => createModule({ ...t.ctx, connected: undefined as never }), TypeError);
  } finally {
    await t.standaloneDb.close();
  }
});
