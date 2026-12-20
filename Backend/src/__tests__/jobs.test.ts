import { test, after } from "node:test";
import { execFileSync } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";
import { UnrecoverableError } from "bullmq";
import { prisma } from "../db/prisma";
import * as connectionRepo from "../repositories/connectionRepo";
import * as labelConfigRepo from "../repositories/labelConfigRepo";
import { processEmailsJob } from "../jobs/processEmailsJob";
import type { JobDeps } from "../jobs/processEmailsJob";
import { handleJob, routeJob } from "../queue/worker";
import * as messageService from "../services/messageService";
import { runSchedulerTick, shouldRun } from "../cron/scheduler";
import {
  FakeProvider,
  FakeQueue,
  ReconnectRequired,
  cleanupAccounts,
  makeAccount,
  makeConnection,
  makeLabel,
  msg,
  newRun,
} from "./helpers/fakes";

// Real local Postgres for the repositories; the mailbox, the AI call and Redis publishing are fakes.
const run = newRun("j");
const accounts: string[] = [];

after(async () => {
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

const setup = async (plan: "free" | "premium" = "free") => {
  const account = await makeAccount(plan);
  accounts.push(account.id);
  return account;
};

type AiResult = {
  id: string;
  label: string;
  type?: any;
  action?: any;
  confidence: number;
  important: boolean;
};

const harness = (
  accountId: string,
  connectionId: string,
  provider: FakeProvider,
  ai: Record<string, Omit<AiResult, "id">>,
) => {
  const published: { channel: string; payload: any }[] = [];
  const classified: any[] = [];
  const deps: Partial<JobDeps> = {
    providerFor: async () => provider,
    classify: async (input: any) => {
      classified.push(input);
      return input.emails
        .filter((e: any) => ai[e.id])
        .map((e: any) => ({ id: e.id, type: "primary", action: "info", ...ai[e.id] }));
    },
    publish: async (channel, payload) => {
      published.push({ channel, payload });
    },
  };
  const go = (extra: Partial<Parameters<typeof processEmailsJob>[0]> = {}, job: any = { data: {} }) =>
    processEmailsJob({ connectionId, accountId, traceId: "t", ...extra }, job, deps);
  return { go, published, classified, deps };
};

const rowsOf = (connectionId: string) =>
  prisma.processedMessage.findMany({ where: { connectionId }, orderBy: { externalId: "asc" } });

// ---------------------------------------------------------------- processEmailsJob

test("job: labels, stars and archives with the old rules, writes rows for its own connection only", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-a@x.test`);
  const b = await makeConnection(account.id, `${run}-b@x.test`);
  await makeLabel(account.id, "promotions", ["sale"]);
  await makeLabel(account.id, "work", ["project"]);

  const provider = new FakeProvider([[msg("m1"), msg("m2"), msg("m3"), msg("m4")]]);
  const h = harness(account.id, a.id, provider, {
    m1: { label: "Work", confidence: 0.9, important: true }, // important -> star
    m2: { label: "promotions", confidence: 0.9, important: false }, // confident promo -> archive
    m3: { label: "promotions", confidence: 0.5, important: false }, // not confident -> label only
    m4: { label: "no-such-label", confidence: 0.95, important: false }, // falls back to promotions -> archive
  });

  const result = await h.go();
  assert.deepEqual(result, { processedCount: 4 });

  const calls = provider.calls;
  for (const id of ["m1", "m2", "m3", "m4"]) {
    assert.ok(calls.some((c) => c.startsWith(`applyLabel ${id} L:AI/`)), `${id} labelled`);
  }
  assert.ok(calls.includes("applyLabel m1 L:AI/work"));
  assert.ok(calls.includes("applyLabel m4 L:AI/promotions"));
  assert.ok(calls.includes("star m1"));
  assert.ok(calls.includes("archive m2") && calls.includes("archive m4"));
  assert.ok(!calls.includes("archive m3") && !calls.includes("star m3"));
  assert.ok(!calls.includes("archive m1"));
  // archiving also removes the star (old archiveEmail ended with unStarEmail)
  assert.ok(calls.indexOf("unstar m2") > calls.indexOf("archive m2"));

  const rows = await rowsOf(a.id);
  assert.deepEqual(rows.map((r) => r.externalId), ["m1", "m2", "m3", "m4"]);
  const by = Object.fromEntries(rows.map((r) => [r.externalId, r]));
  assert.equal(by.m1.isImportant, true);
  assert.equal(by.m1.isArchived, false);
  assert.equal(by.m1.category, "work");
  assert.equal(by.m2.isArchived, true);
  assert.equal(by.m2.isImportant, false);
  assert.deepEqual(by.m2.originalLabels, ["INBOX", "CATEGORY_UPDATES"]);
  assert.equal(by.m3.isArchived, false);
  assert.equal(by.m3.isImportant, false);
  assert.equal(by.m4.category, "promotions");
  assert.equal(by.m4.isArchived, true);

  assert.equal((await rowsOf(b.id)).length, 0, "the other connection got nothing");

  // progress events carry the account and the connection, on the two known channels
  assert.ok(h.published.length >= 2);
  for (const p of h.published) {
    assert.equal(p.channel, "job-progress");
    assert.equal(p.payload.accountId, account.id);
    assert.equal(p.payload.connectionId, a.id);
  }
  assert.ok(h.published.some((p) => p.payload.stage === "fetching"));
  assert.ok(h.published.some((p) => p.payload.stage === "processing" && p.payload.processed === 4));
});

test("job: opted-out labels are not offered to the AI and not created in the mailbox", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-c@x.test`);
  const b = await makeConnection(account.id, `${run}-d@x.test`);
  const promos = await makeLabel(account.id, "promotions");
  await makeLabel(account.id, "work");
  assert.equal(await labelConfigRepo.setOptOut(account.id, promos.id, a.id, true), true);

  const pa = new FakeProvider([[msg("x1")]]);
  const ha = harness(account.id, a.id, pa, { x1: { label: "work", confidence: 0.4, important: false } });
  await ha.go();
  assert.deepEqual(ha.classified[0].labels.map((l: any) => l.name), ["work"]);
  assert.ok(!pa.calls.some((c) => c.includes("promotions")));

  // the same account's other connection still sees both
  const pb = new FakeProvider([[msg("x2")]]);
  const hb = harness(account.id, b.id, pb, { x2: { label: "work", confidence: 0.4, important: false } });
  await hb.go();
  assert.deepEqual(hb.classified[0].labels.map((l: any) => l.name).sort(), ["promotions", "work"]);
});

test("job: already processed messages are skipped unless includeProcessed", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-e@x.test`);
  await makeLabel(account.id, "work");
  const ai = { y1: { label: "work", confidence: 0.4, important: false } };

  const first = harness(account.id, a.id, new FakeProvider([[msg("y1")]]), ai);
  assert.deepEqual(await first.go(), { processedCount: 1 });

  const second = harness(account.id, a.id, new FakeProvider([[msg("y1")]]), ai);
  assert.deepEqual(await second.go(), { processedCount: 0 });
  assert.equal(second.classified.length, 0);

  const third = harness(account.id, a.id, new FakeProvider([[msg("y1")]]), ai);
  assert.deepEqual(await third.go({ includeProcessed: true }), { processedCount: 1 });
});

test("job: no labels, nothing to do", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-f@x.test`);
  const h = harness(account.id, a.id, new FakeProvider([[msg("z1")]]), {});
  assert.deepEqual(await h.go(), { processedCount: 0 });
  assert.equal(h.classified.length, 0);
});

test("job: a connection that no longer exists returns 0 and does not throw or build a provider", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-g@x.test`);
  await makeLabel(account.id, "work");
  await connectionRepo.remove(account.id, a.id);

  let built = 0;
  const published: unknown[] = [];
  const result = await processEmailsJob(
    { connectionId: a.id, accountId: account.id, traceId: "t" },
    { data: {} },
    {
      providerFor: async () => {
        built++;
        return new FakeProvider([]);
      },
      publish: async (_c, p) => {
        published.push(p);
      },
    },
  );
  assert.deepEqual(result, { processedCount: 0 });
  assert.equal(built, 0);
  assert.deepEqual(published, []);
});

test("job: a connection deleted while the job runs ends cleanly, writes nothing and stops announcing", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-h@x.test`);
  await makeLabel(account.id, "promotions");
  await makeLabel(account.id, "work");

  const provider = new FakeProvider([[msg("d1"), msg("d2")], [msg("d3")], [msg("d4")]]);
  const h = harness(account.id, a.id, provider, {
    d1: { label: "promotions", confidence: 0.9, important: false },
    d2: { label: "work", confidence: 0.5, important: true },
    d3: { label: "work", confidence: 0.5, important: false },
    d4: { label: "work", confidence: 0.5, important: false },
  });
  // The user deletes the connection while the first batch is being classified.
  const realClassify = h.deps.classify!;
  h.deps.classify = async (input) => {
    await connectionRepo.remove(account.id, a.id);
    return realClassify(input);
  };

  const result = await processEmailsJob(
    { connectionId: a.id, accountId: account.id, traceId: "t" },
    { data: {} },
    h.deps,
  );
  assert.deepEqual(result, { processedCount: 0 });
  assert.equal((await rowsOf(a.id)).length, 0, "no orphan rows");
  assert.ok(!h.published.some((p) => p.payload.stage === "processing"), "no progress after the delete");
});

test("job: ReconnectRequired from the provider becomes an UnrecoverableError (no retries)", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-i@x.test`);
  await makeLabel(account.id, "work");

  // while building the provider
  await assert.rejects(
    processEmailsJob({ connectionId: a.id, accountId: account.id, traceId: "t" }, undefined, {
      providerFor: async () => {
        throw new ReconnectRequired();
      },
    }),
    (e: unknown) => e instanceof UnrecoverableError,
  );

  // while fetching, after some work was done
  const mid = harness(account.id, a.id, new FakeProvider([[msg("r1")]], new ReconnectRequired()), {
    r1: { label: "work", confidence: 0.4, important: false },
  });
  await assert.rejects(mid.go(), (e: unknown) => e instanceof UnrecoverableError);
});

test("job: with the real providerFor, a needs_reconnect connection fails once as unrecoverable and the job never flags it again", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-j@x.test`);
  await makeLabel(account.id, "work");
  await connectionRepo.markNeedsReconnect(a.id);

  await assert.rejects(
    processEmailsJob({ connectionId: a.id, accountId: account.id, traceId: "t" }),
    (e: unknown) => e instanceof UnrecoverableError,
  );
  assert.equal((await connectionRepo.findById(a.id))!.status, "needs_reconnect");
});

test("job: other errors are rethrown unchanged so BullMQ retries them", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-k@x.test`);
  await makeLabel(account.id, "work");
  const h = harness(account.id, a.id, new FakeProvider([[msg("e1")]]), {});
  h.deps.classify = async () => {
    throw new Error("ai down");
  };
  await assert.rejects(
    processEmailsJob({ connectionId: a.id, accountId: account.id, traceId: "t" }, undefined, h.deps),
    (e: unknown) => e instanceof Error && e.message === "ai down" && !(e instanceof UnrecoverableError),
  );
});

test("job: a stream failure waits for running batches before failing, so nothing runs after the job ends", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-st@x.test`);
  await makeLabel(account.id, "work");

  const provider = new FakeProvider([[msg("w1"), msg("w2")]], new Error("stream broke"));
  const h = harness(account.id, a.id, provider, {
    w1: { label: "work", confidence: 0.4, important: true },
    w2: { label: "work", confidence: 0.4, important: false },
  });
  let classifyDone = false;
  const realClassify = h.deps.classify!;
  h.deps.classify = async (input) => {
    await new Promise((r) => setTimeout(r, 150)); // still in flight when the stream throws
    const out = await realClassify(input);
    classifyDone = true;
    return out;
  };

  await assert.rejects(h.go(), /stream broke/);
  assert.equal(classifyDone, true, "the running batch finished before the job reported failure");

  const callsAtEnd = provider.calls.length;
  const rowsAtEnd = (await rowsOf(a.id)).length;
  const eventsAtEnd = h.published.length;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(provider.calls.length, callsAtEnd, "no provider calls after the job ended");
  assert.equal((await rowsOf(a.id)).length, rowsAtEnd, "no rows written after the job ended");
  assert.equal(h.published.length, eventsAtEnd, "no events after the job ended");
});

test("job: a connection deleted before the mailbox said ReconnectRequired ends with 0, not an unrecoverable failure", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-gr@x.test`);
  await makeLabel(account.id, "work");

  // gone while the provider was being built
  const result = await processEmailsJob(
    { connectionId: a.id, accountId: account.id, traceId: "t" },
    undefined,
    {
      providerFor: async () => {
        await connectionRepo.remove(account.id, a.id);
        throw new ReconnectRequired();
      },
    },
  );
  assert.deepEqual(result, { processedCount: 0 });

  // and while fetching
  const b = await makeConnection(account.id, `${run}-gr2@x.test`);
  const stream = new FakeProvider([[msg("g1")]], new ReconnectRequired());
  const h = harness(account.id, b.id, stream, { g1: { label: "work", confidence: 0.4, important: false } });
  const realClassify = h.deps.classify!;
  h.deps.classify = async (input) => {
    await connectionRepo.remove(account.id, b.id);
    return realClassify(input);
  };
  assert.deepEqual(await h.go(), { processedCount: 0 });
});

// ---------------------------------------------------------------- message service

test("messageService: star, unstar, archive and unarchive talk to the provider and record the result", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-ms@x.test`);
  await makeLabel(account.id, "work");
  const provider = new FakeProvider([[msg("s1")]]);
  const h = harness(account.id, a.id, provider, { s1: { label: "work", confidence: 0.4, important: false } });
  await h.go();
  provider.calls = [];

  await messageService.star(a.id, "s1", provider);
  assert.deepEqual(provider.calls, ["star s1"]);
  assert.equal((await rowsOf(a.id))[0].isImportant, true);

  await messageService.archive(a.id, "s1", provider);
  assert.deepEqual(provider.calls.slice(1), ["archive s1", "unstar s1"]);
  let row = (await rowsOf(a.id))[0];
  assert.equal(row.isArchived, true);
  assert.equal(row.isImportant, false);
  assert.deepEqual(row.originalLabels, ["INBOX", "CATEGORY_UPDATES"]);

  await messageService.unarchive(a.id, "s1", provider);
  assert.equal(provider.calls[provider.calls.length - 1], "unarchive s1 INBOX,CATEGORY_UPDATES");
  assert.equal((await rowsOf(a.id))[0].isArchived, false);

  await messageService.unstar(a.id, "s1", provider);
  assert.equal(provider.calls[provider.calls.length - 1], "unstar s1");

  // archiving a message that was never classified creates its row
  await messageService.archive(a.id, "never-seen", provider);
  row = (await prisma.processedMessage.findUnique({
    where: { connectionId_externalId: { connectionId: a.id, externalId: "never-seen" } },
  }))!;
  assert.equal(row.isArchived, true);

  await assert.rejects(messageService.unarchive(a.id, "no-record", provider), /No archived record/);
});

// ---------------------------------------------------------------- worker handler

const fakeJob = (id: string, data: any, name = "process-user-emails") => ({ id, name, data }) as any;

test("worker: records the count and stamps the manual run time for manual jobs", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-l@x.test`);
  let seen: any;
  await handleJob(fakeJob(`manual-${a.id}-1`, { connectionId: a.id, accountId: account.id, jobType: "free" }), {
    process: async (params) => {
      seen = params;
      return { processedCount: 3 };
    },
  });
  assert.equal(seen.connectionId, a.id);
  assert.equal(seen.accountId, account.id);
  const after = (await connectionRepo.findById(a.id))!;
  assert.equal(after.lastProcessedCount, 3);
  assert.ok(after.lastManualRunAt);
  assert.equal(after.lastScheduledRunAt, null);
  assert.equal(after.isRunning, false);
});

test("worker: a cron job releases the lock and stamps the scheduled run time, even when the job fails", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-m@x.test`);
  assert.equal(await connectionRepo.claimCronRun(a.id), true);

  await assert.rejects(
    handleJob(fakeJob(`cron-${a.id}-1`, { connectionId: a.id, accountId: account.id, jobType: "premium" }), {
      process: async () => {
        throw new Error("boom");
      },
    }),
    /boom/,
  );
  const after = (await connectionRepo.findById(a.id))!;
  assert.equal(after.isRunning, false);
  assert.ok(after.lastScheduledRunAt);
});

test("worker: a failing finishRun never replaces the job's own error", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-fr@x.test`);
  const brokenRepo = {
    recordProcessed: async () => ({ count: 0 }),
    finishRun: async () => {
      throw Object.assign(new Error("db down: secret detail"), { code: "P1001" });
    },
  } as any;

  // an unrecoverable job stays unrecoverable
  await assert.rejects(
    handleJob(fakeJob(`manual-${a.id}-2`, { connectionId: a.id, accountId: account.id }), {
      repo: brokenRepo,
      process: async () => {
        throw new UnrecoverableError("Reconnect required");
      },
    }),
    (e: unknown) => e instanceof UnrecoverableError,
  );
  // a successful job still succeeds
  const ok = await handleJob(fakeJob(`manual-${a.id}-3`, { connectionId: a.id, accountId: account.id }), {
    repo: brokenRepo,
    process: async () => ({ processedCount: 0 }),
  });
  assert.deepEqual(ok, { processedCount: 0 });
});

test("worker: a job for a deleted connection completes without error", async () => {
  const account = await setup();
  const a = await makeConnection(account.id, `${run}-n@x.test`);
  await connectionRepo.remove(account.id, a.id);
  await handleJob(fakeJob(`manual-${a.id}-1`, { connectionId: a.id, accountId: account.id }), {
    process: async () => ({ processedCount: 2 }),
  });
});

test("worker: jobs with another name are ignored", async () => {
  let called = false;
  const r = await routeJob(fakeJob("x", { connectionId: "c" }, "something-else"), {
    process: async () => {
      called = true;
      return { processedCount: 0 };
    },
  });
  assert.equal(r, undefined);
  assert.equal(called, false);
});

// ---------------------------------------------------------------- scheduler

const fixedNow = new Date("2026-12-19T10:00:00.000Z");
const minutesAgo = (m: number) => new Date(fixedNow.getTime() - m * 60000);

// Lists only this test's connections, so the tick never touches other rows of the dev database.
const tick = (queue: FakeQueue, ids: string[], now = fixedNow) =>
  runSchedulerTick({
    queue,
    now: () => now,
    listScheduled: () => prisma.connection.findMany({ where: { id: { in: ids } } }),
  });

const schedule = (id: string, over: Record<string, unknown> = {}) =>
  prisma.connection.update({
    where: { id },
    data: { scheduleEnabled: true, scheduleType: "interval", intervalMinutes: 5, ...over },
  });

test("scheduler: one job per due connection, jobType from the account's plan, none for needs_reconnect or disabled", async () => {
  const free = await setup("free");
  const premium = await setup("premium");
  const f1 = await makeConnection(free.id, `${run}-s1@x.test`);
  const f2 = await makeConnection(free.id, `${run}-s2@x.test`);
  const p1 = await makeConnection(premium.id, `${run}-s3@x.test`);
  const broken = await makeConnection(free.id, `${run}-s4@x.test`);
  const off = await makeConnection(free.id, `${run}-s5@x.test`);
  const notYet = await makeConnection(free.id, `${run}-s6@x.test`);

  for (const c of [f1, f2, p1, broken]) await schedule(c.id);
  await schedule(off.id, { scheduleEnabled: false });
  await schedule(notYet.id, { lastScheduledRunAt: minutesAgo(2) });
  await connectionRepo.markNeedsReconnect(broken.id);

  const queue = new FakeQueue();
  const ids = [f1, f2, p1, broken, off, notYet].map((c) => c.id);
  await tick(queue, ids);

  const byConn = new Map(queue.jobs.map((j) => [j.data.connectionId, j]));
  assert.equal(queue.jobs.length, 3);
  assert.deepEqual([...byConn.keys()].sort(), [f1.id, f2.id, p1.id].sort());
  assert.equal(byConn.get(f1.id)!.data.jobType, "free");
  assert.equal(byConn.get(p1.id)!.data.jobType, "premium");
  assert.equal(byConn.get(p1.id)!.data.accountId, premium.id);
  assert.equal(byConn.get(f1.id)!.id, `cron-${f1.id}-${fixedNow.getTime()}`);
  assert.equal(byConn.get(f1.id)!.opts.priority, 1);
  assert.ok(byConn.get(f1.id)!.data.traceId);
  assert.equal(byConn.get(f1.id)!.name, "process-user-emails");
  // the window starts 5 minutes back when there was no earlier run, and ends now
  assert.equal(new Date(byConn.get(f1.id)!.data.startTime).getTime(), fixedNow.getTime() - 5 * 60000);
  assert.equal(new Date(byConn.get(f1.id)!.data.endTime).getTime(), fixedNow.getTime());

  // locks were taken and the run time recorded for the queued ones only
  assert.equal((await connectionRepo.findById(f1.id))!.isRunning, true);
  assert.equal((await connectionRepo.findById(f1.id))!.lastScheduledRunAt?.getTime(), fixedNow.getTime());
  assert.equal((await connectionRepo.findById(broken.id))!.isRunning, false);
  assert.equal((await connectionRepo.findById(off.id))!.isRunning, false);
  assert.equal((await connectionRepo.findById(notYet.id))!.isRunning, false);
});

test("scheduler: a second tick while the first job is running enqueues nothing", async () => {
  const account = await setup();
  const c = await makeConnection(account.id, `${run}-t1@x.test`);
  await schedule(c.id);
  const queue = new FakeQueue();

  await tick(queue, [c.id]);
  await tick(queue, [c.id], new Date(fixedNow.getTime() + 60_000));
  await tick(queue, [c.id], new Date(fixedNow.getTime() + 2 * 60_000));
  assert.equal(queue.jobs.length, 1);
});

test("scheduler: a manual or bulk run in progress blocks the tick", async () => {
  const account = await setup();
  const c = await makeConnection(account.id, `${run}-t2@x.test`);
  await schedule(c.id);
  await prisma.connection.update({ where: { id: c.id }, data: { isRunning: true, runningType: "bulk" } });
  const queue = new FakeQueue();
  await tick(queue, [c.id]);
  assert.equal(queue.jobs.length, 0);
});

test("scheduler: a stale cron lock (over 10 minutes) is reset and the connection runs again; a fresh one is not", async () => {
  const account = await setup();
  const stale = await makeConnection(account.id, `${run}-t3@x.test`);
  const fresh = await makeConnection(account.id, `${run}-t4@x.test`);
  for (const c of [stale, fresh]) await schedule(c.id);
  await prisma.connection.update({
    where: { id: stale.id },
    data: { isRunning: true, runningType: "cron", lastScheduledRunAt: minutesAgo(11) },
  });
  await prisma.connection.update({
    where: { id: fresh.id },
    data: { isRunning: true, runningType: "cron", lastScheduledRunAt: minutesAgo(9) },
  });

  const queue = new FakeQueue();
  await tick(queue, [stale.id, fresh.id]);
  assert.deepEqual(queue.jobs.map((j) => j.data.connectionId), [stale.id]);
  assert.equal((await connectionRepo.findById(stale.id))!.isRunning, true); // re-claimed for the new run
});

test("scheduler: a queue failure gives the lock back so the next tick can retry", async () => {
  const account = await setup();
  const c = await makeConnection(account.id, `${run}-t5@x.test`);
  await schedule(c.id);
  const queue = new FakeQueue();
  queue.failNext = true;

  await tick(queue, [c.id]);
  assert.equal(queue.jobs.length, 0);
  assert.equal((await connectionRepo.findById(c.id))!.isRunning, false);

  await tick(queue, [c.id]);
  assert.equal(queue.jobs.length, 1);
});

test("scheduler: shouldRun keeps its interval and daily rules", () => {
  const base = {
    scheduleEnabled: true,
    scheduleType: "interval",
    intervalMinutes: 10,
    dailyTime: "09:00",
    lastScheduledRunAt: null,
  } as any;
  assert.equal(shouldRun(base, fixedNow), true);
  assert.equal(shouldRun({ ...base, lastScheduledRunAt: minutesAgo(9) }, fixedNow), false);
  assert.equal(shouldRun({ ...base, lastScheduledRunAt: minutesAgo(10) }, fixedNow), true);
  assert.equal(shouldRun({ ...base, scheduleEnabled: false }, fixedNow), false);
  // daily: 09:00 IST is 03:30 UTC; it is 10:00 UTC, so due unless it already ran after 03:30 today
  const daily = { ...base, scheduleType: "daily" };
  assert.equal(shouldRun(daily, fixedNow), true);
  assert.equal(shouldRun({ ...daily, lastScheduledRunAt: minutesAgo(30) }, fixedNow), false);
  assert.equal(shouldRun({ ...daily, dailyTime: "23:00" }, fixedNow), false);
});

// A live Redis client keeps a process alive (ioredis retries forever with no server), so a child
// that only imports these modules must exit by itself.
test("importing the job, worker, scheduler, queue and publish modules opens no Redis connection", () => {
  const code = [
    "require('./src/config');", // loads .env first, as server.ts does
    "require('./src/jobs/processEmailsJob');",
    "require('./src/queue/worker');",
    "require('./src/queue/emailQueue');",
    "require('./src/queue/publish');",
    "require('./src/cron/scheduler');",
    "require('./src/app').createApp({ rateLimit: false, legacyRoutes: false });",
    "console.log('imported');",
  ].join("");
  const out = execFileSync(process.execPath, ["--require", "ts-node/register", "-e", code], {
    cwd: path.resolve(__dirname, "..", ".."),
    timeout: 120_000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.match(out, /imported/);
});
