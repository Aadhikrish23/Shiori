import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer, type Server } from "node:http";
import { io as connect, type Socket } from "socket.io-client";
import { prisma } from "../db/prisma";
import { createApp } from "../app";
import { startStandalone } from "../standalone";
import type { StandaloneServer } from "../standalone";
import type { RedisBus } from "../standalone/socketRelay";
import { DbNotBound, schemaName } from "../module/db";
import { QueueNotBound, getEmailQueue } from "../queue/emailQueue";
import { publish, setPublisher } from "../queue/publish";
import { setMailTransport } from "../services/mailer";
import { setGoogleConnectClient, setOnConnectionRemoved } from "../services/connectionService";
import * as runJobRepo from "../repositories/runJobRepo";
import { PROCESS_JOB, TICK_JOB } from "../jobs/registerJobs";
import { Client, captureMail, cleanupAccounts, listen, makeConnection, newRun, signIn } from "./helpers/fakes";
import { rebindBootstrap } from "./helpers/bootstrap";
import { fakeJobs, testEnvironment } from "./helpers/ctx";

// startStandalone for real (HTTP, sessions, sockets, the module) over the dev database, with the two things that need
// Redis replaced: the pub/sub bus (an in-memory loop-back) and the job runner (records, runs nothing).
const run = newRun("st");
const accounts: string[] = [];
const sockets: Socket[] = [];
const started: StandaloneServer[] = [];
let n = 0;

class FakeBus implements RedisBus {
  listeners = new Map<string, ((m: string) => void)[]>();
  connected = 0;
  closed = 0;
  published: { channel: string; message: string }[] = [];
  async connect() {
    this.connected++;
  }
  async publish(channel: string, message: string) {
    this.published.push({ channel, message });
    for (const l of this.listeners.get(channel) ?? []) l(message);
    return 1;
  }
  async subscribe(channel: string, listener: (m: string) => void) {
    this.listeners.set(channel, [...(this.listeners.get(channel) ?? []), listener]);
  }
  async close() {
    this.closed++;
  }
}

const boot = async () => {
  const bus = new FakeBus();
  const jobs = fakeJobs();
  const s = await startStandalone({ env: testEnvironment(), port: 0, bus, jobs });
  started.push(s);
  return { s, bus, jobs, base: `http://127.0.0.1:${s.port}` };
};

afterEach(() => {
  for (const s of sockets.splice(0)) s.close();
});

after(async () => {
  for (const s of started) await s.close();
  setMailTransport(null);
  setOnConnectionRemoved(null);
  setGoogleConnectClient(null);
  setPublisher(null);
  rebindBootstrap();
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

test("standalone: GET /api/auth/me still answers { user: null } with 401 without a session", async () => {
  const { base } = await boot();
  const res = await fetch(`${base}/api/auth/me`);
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { user: null });
  // The module's routes sit behind the same session guard, with the same body as before.
  const guarded = await fetch(`${base}/api/email/stats`);
  assert.equal(guarded.status, 401);
  assert.equal(await guarded.text(), JSON.stringify({ message: "Unauthorized" }));
});

test("standalone: startup binds the module, registers its jobs and starts the runner once", async () => {
  const { jobs } = await boot();
  assert.ok(schemaName());
  assert.ok(getEmailQueue());
  assert.deepEqual([...jobs.handlers.keys()], [PROCESS_JOB]);
  assert.deepEqual(jobs.schedules.map((x) => x.name), [TICK_JOB]);
  assert.equal(jobs.started, 1);
});

test("standalone: a signed-in account reaches the module routes and starting a run goes through run_jobs and ctx.jobs", async () => {
  captureMail();
  const { base, jobs } = await boot();
  const { c, accountId } = await signIn(() => base, `${run}-${n++}@test.local`);
  accounts.push(accountId);
  assert.deepEqual((await c.get("/api/connections")).json, []);

  const conn = await makeConnection(accountId, `${run}-${n++}@x.test`);
  const started1 = await c.post("/api/email/process-user", { connectionIds: [conn.id] });
  assert.equal(started1.status, 200, started1.text);
  assert.equal(jobs.enqueued.length, 1);
  assert.equal(jobs.enqueued[0]!.name, PROCESS_JOB);
  const { jobKey, connectionId, workspaceId } = jobs.enqueued[0]!.payload;
  assert.equal(connectionId, conn.id);
  assert.equal(workspaceId, conn.workspaceId);
  assert.equal((await runJobRepo.find(jobKey))!.state, "waiting");

  setGoogleConnectClient({ exchangeCode: async () => { throw new Error("unused"); }, revoke: async () => {} });
  // Disconnecting the mailbox removes its queued run (the connection-removed hook).
  assert.equal((await c.delete(`/api/connections/${conn.id}`)).status, 204);
  assert.equal(await runJobRepo.find(jobKey), null);
});

test("standalone: job events published through the module reach only that account's sockets, via the bus", async () => {
  captureMail();
  const { base, bus } = await boot();
  const a = await signIn(() => base, `${run}-${n++}@test.local`);
  const b = await signIn(() => base, `${run}-${n++}@test.local`);
  accounts.push(a.accountId, b.accountId);
  const open = async (cookie: string) => {
    const s = connect(base, { transports: ["websocket"], reconnection: false, extraHeaders: { cookie } });
    sockets.push(s);
    await new Promise<void>((resolve, reject) => (s.once("connect", () => resolve()), s.once("connect_error", reject)));
    return s;
  };
  const sa = await open(a.cookie);
  const sb = await open(b.cookie);
  const gotA: unknown[] = [];
  const gotB: unknown[] = [];
  sa.on("job-progress", (p) => gotA.push(p));
  sb.on("job-progress", (p) => gotB.push(p));
  sa.on("job-complete", (p) => gotA.push(p));
  await new Promise((r) => setTimeout(r, 150));

  await publish("job-progress", { accountId: a.accountId, connectionId: "c", stage: "fetching" });
  await publish("job-complete", { accountId: a.accountId, connectionId: "c" });
  await publish("job-progress", { connectionId: "no account" });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(bus.published.length, 3, "the publisher is the Redis one");
  assert.deepEqual(gotA, [{ accountId: a.accountId, connectionId: "c", stage: "fetching" }, { accountId: a.accountId, connectionId: "c" }]);
  assert.deepEqual(gotB, []);
});

test("standalone: close unbinds the module's seams, stops the runner and closes the bus; the shell can start again", async () => {
  const { s, bus, jobs } = await boot();
  setPublisher(async () => {});
  await s.close();
  await s.close();
  assert.equal(jobs.closed, 1);
  assert.equal(bus.closed, 1);
  assert.throws(() => schemaName(), DbNotBound);
  assert.throws(() => getEmailQueue(), QueueNotBound);
  await assert.rejects(fetch(`http://127.0.0.1:${s.port}/api/auth/me`));
  rebindBootstrap();

  const again = await boot();
  assert.equal((await fetch(`${again.base}/api/auth/me`)).status, 401);
  await again.s.close();
  rebindBootstrap();
});

test("standalone: a start that fails half way unwinds what it bound", async () => {
  const bus = new FakeBus();
  bus.connect = async () => {
    throw new Error("redis down");
  };
  const jobs = fakeJobs();
  await assert.rejects(startStandalone({ env: testEnvironment(), port: 0, bus, jobs }), /redis down/);
  assert.equal(jobs.started, 0);
  assert.throws(() => getEmailQueue(), QueueNotBound);
  await assert.rejects(startStandalone({ env: { DATABASE_URL: "x" }, port: 0, bus: new FakeBus(), jobs: fakeJobs() }), /Invalid configuration/);
});

test("standalone: the per-account reply limits still apply in front of an injected router", async () => {
  captureMail();
  const inner = express.Router();
  inner.post("/api/email/:connectionId/:id/suggest-reply", (_req, res) => void res.json({ ok: true }));
  inner.post("/api/email/:connectionId/:id/reply-draft", (_req, res) => void res.json({ ok: true }));
  const { app } = createApp({ rateLimit: false, router: inner, suggestRateLimit: { limit: 1, windowMs: 60_000 }, draftRateLimit: false });
  const server: Server = createServer(app);
  const base = await listen(server);
  try {
    const { c, accountId } = await signIn(() => base, `${run}-${n++}@test.local`);
    accounts.push(accountId);
    const id = "11111111-2222-4333-8444-555555555555";
    assert.equal((await c.post(`/api/email/${id}/${id}/suggest-reply`)).status, 200);
    const limited = await c.post(`/api/email/${id}/${id}/suggest-reply`);
    assert.equal(limited.status, 429);
    assert.equal(limited.json.code, "rate_limited");
    assert.equal((await c.post(`/api/email/${id}/${id}/reply-draft`)).status, 200);
    assert.equal((await new Client(() => base).post(`/api/email/${id}/${id}/suggest-reply`)).status, 401, "no session: the guard answers first");
  } finally {
    server.close();
  }
});
