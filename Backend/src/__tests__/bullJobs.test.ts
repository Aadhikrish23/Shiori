import { test } from "node:test";
import assert from "node:assert/strict";
import { UnrecoverableError } from "bullmq";
import { createBullJobs, ATTEMPTS, BACKOFF_MS, CONCURRENCY } from "../standalone/bullJobs";
import type { BullQueueLike, BullWorkerLike } from "../standalone/bullJobs";
import { recordingLogger } from "./helpers/ctx";

// standalone/bullJobs.ts with BullMQ, Redis and node-cron replaced by fakes: what it passes to them, and what it does with
// what they hand back. (The real thing needs Redis; CI has none.)

type Added = { name: string; data: unknown; opts: Record<string, any> };

const harness = () => {
  const logger = recordingLogger();
  const added: Added[] = [];
  const held = new Map<string, { state: string; removed: boolean }>();
  const queue: BullQueueLike & { closed: number } = {
    closed: 0,
    async add(name, data, opts) {
      added.push({ name, data, opts: opts as Record<string, any> });
    },
    async getJob(id) {
      const j = held.get(id);
      return j ? { getState: async () => j.state, remove: async () => void (j.removed = true) } : null;
    },
    async close() {
      this.closed++;
    },
  };
  let processor: ((job: { name: string; data: unknown }) => Promise<void>) | undefined;
  const events = new Map<string, (...a: any[]) => void>();
  const worker: BullWorkerLike & { closed: number } = {
    closed: 0,
    on(event, fn) {
      events.set(event, fn);
    },
    async close() {
      this.closed++;
    },
  };
  const fires: (() => void)[] = [];
  const stopped: string[] = [];
  const made = { connection: 0, queue: 0, worker: 0, quit: 0 };
  const connection = { on() {}, async quit() { made.quit++; } } as never;
  const jobs = createBullJobs({
    redisUrl: "redis://unused",
    logger,
    makeConnection: () => (made.connection++, connection),
    makeQueue: () => (made.queue++, queue),
    makeWorker: (p) => ((made.worker++, (processor = p)), worker),
    schedule: ((expr: string, fn: () => void) => {
      fires.push(fn);
      return { stop: () => void stopped.push(expr) };
    }) as never,
  });
  return { jobs, logger, added, held, queue, worker, events, fires, stopped, made, run: (job: { name: string; data: unknown }) => processor!(job) };
};

test("bullJobs: nothing connects until it is used", () => {
  const h = harness();
  h.jobs.handle("x", async () => {});
  h.jobs.schedule("tick", "* * * * *", async () => {});
  assert.deepEqual(h.made, { connection: 0, queue: 0, worker: 0, quit: 0 });
});

test("bullJobs: enqueue adds under the job's name with the key as id, the priority, 3 attempts and exponential backoff", async () => {
  const h = harness();
  const payload = { jobKey: "k-1", connectionId: "c", workspaceId: "w", priority: 5 };
  await h.jobs.enqueue("process-user-emails", payload);
  assert.equal(h.added.length, 1);
  assert.equal(h.added[0]!.name, "process-user-emails");
  assert.deepEqual(h.added[0]!.data, payload);
  assert.deepEqual(h.added[0]!.opts, {
    jobId: "k-1",
    priority: 5,
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: 50,
    removeOnFail: false,
  });
  assert.equal(ATTEMPTS, 3);
  assert.equal(BACKOFF_MS, 5000);
  assert.equal(CONCURRENCY, 3);
});

test("bullJobs: no priority (null) and no key leave those options out", async () => {
  const h = harness();
  await h.jobs.enqueue("n", { jobKey: "k", priority: null });
  await h.jobs.enqueue("n", {});
  assert.equal("priority" in h.added[0]!.opts, false);
  assert.equal(h.added[0]!.opts.jobId, "k");
  assert.equal("jobId" in h.added[1]!.opts, false);
});

test("bullJobs: a finished job of the same key is replaced, a live one is left (the add is the duplicate)", async () => {
  const h = harness();
  h.held.set("done", { state: "completed", removed: false });
  h.held.set("dead", { state: "failed", removed: false });
  h.held.set("busy", { state: "active", removed: false });
  h.held.set("wait", { state: "waiting", removed: false });
  for (const k of ["done", "dead", "busy", "wait"]) await h.jobs.enqueue("n", { jobKey: k });
  assert.deepEqual(
    [...h.held].map(([k, v]) => [k, v.removed]),
    [["done", true], ["dead", true], ["busy", false], ["wait", false]],
  );
  assert.equal(h.added.length, 4);
});

test("bullJobs: the worker hands a job's payload to the handler registered under its name", async () => {
  const h = harness();
  const got: unknown[] = [];
  h.jobs.handle("a", async (p) => void got.push(["a", p]));
  h.jobs.handle("b", async (p) => void got.push(["b", p]));
  h.jobs.start();
  await h.run({ name: "b", data: { n: 2 } });
  await h.run({ name: "a", data: { n: 1 } });
  assert.deepEqual(got, [["b", { n: 2 }], ["a", { n: 1 }]]);
});

test("bullJobs: a handler's error reaches BullMQ (so it retries); a job nobody handles is unrecoverable", async () => {
  const h = harness();
  h.jobs.handle("boom", async () => {
    throw new Error("try again");
  });
  h.jobs.start();
  await assert.rejects(h.run({ name: "boom", data: {} }), /try again/);
  await assert.rejects(h.run({ name: "nope", data: {} }), UnrecoverableError);
});

test("bullJobs: start twice makes one worker; worker events are logged", async () => {
  const h = harness();
  h.jobs.start();
  h.jobs.start();
  assert.equal(h.made.worker, 1);
  h.events.get("failed")!({ id: "j" }, Object.assign(new Error("secret mail text"), { code: "E1" }));
  h.events.get("error")!(new Error("redis down"));
  const failed = h.logger.lines.find((l) => l.message === "job failed")!;
  assert.deepEqual(failed.fields, { jobId: "j", errorName: "Error", errorCode: "E1" });
  assert.ok(!JSON.stringify(h.logger.lines).includes("secret mail text"), "messages are never logged");
});

test("bullJobs: schedules start with start(), a failing one is logged, close stops them and everything it opened", async () => {
  const h = harness();
  let ran = 0;
  h.jobs.schedule("tick", "* * * * *", async () => void ran++);
  h.jobs.schedule("bad", "*/5 * * * *", async () => {
    throw new Error("nope");
  });
  assert.equal(h.fires.length, 0);
  h.jobs.start();
  assert.equal(h.fires.length, 2);
  h.fires[0]!();
  h.fires[1]!();
  await new Promise((r) => setImmediate(r));
  assert.equal(ran, 1);
  assert.ok(h.logger.lines.some((l) => l.level === "error" && l.message === "bad failed"));

  await h.jobs.enqueue("n", {}); // opens the queue
  await h.jobs.close();
  assert.deepEqual(h.stopped, ["* * * * *", "*/5 * * * *"]);
  assert.equal(h.worker.closed, 1);
  assert.equal(h.queue.closed, 1);
  assert.equal(h.made.quit, 1);
  await h.jobs.close(); // twice is fine
  assert.equal(h.worker.closed, 1);
  h.jobs.start(); // and a closed runner does not start again
  assert.equal(h.made.worker, 1);
});

test("bullJobs: a bad cron expression fails at registration", () => {
  const h = harness();
  assert.throws(() => h.jobs.schedule("x", "not a cron", async () => {}), /bad cron expression/);
});
