import { test, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { prisma } from "../db/prisma";
import { createAuthenticated } from "../module/auth";
import { ProblemError } from "../module/contract";
import { createStandaloneDb, getAuthFromSession } from "../standalone/ctx";
import { readEnv } from "../standalone/env";
import { errorHandler } from "../middlewares/errorHandler";
import { cleanupAccounts, makeAccount, newRun } from "./helpers/fakes";
import { recordingLogger, testEnvironment } from "./helpers/ctx";

const accounts: string[] = [];

// True when `needle` appears anywhere in the value, walking objects, arrays and Error instances (message, stack, own props).
const containsText = (value: unknown, needle: string, seen = new Set<unknown>()): boolean => {
  if (typeof value === "string") return value.includes(needle);
  if (value === null || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  if (value instanceof Error && (value.message.includes(needle) || (value.stack ?? "").includes(needle))) return true;
  return Reflect.ownKeys(value).some((k) => containsText((value as Record<PropertyKey, unknown>)[k], needle, seen));
};
const env = readEnv(testEnvironment());
const open = (extra: Partial<Parameters<typeof createStandaloneDb>[0]> = {}) => {
  const logger = recordingLogger();
  const s = createStandaloneDb({ connectionString: env.databaseUrl, schema: env.schema, logger, ...extra });
  return { ...s, logger };
};

after(async () => {
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

test("standaloneCtx: forEachWorkspace visits each account's workspace once and swallows a failing callback", async () => {
  const a = await makeAccount();
  const b = await makeAccount();
  const c = await makeAccount();
  accounts.push(a.id, b.id, c.id);
  const mine = new Set([a.workspaceId, b.workspaceId, c.workspaceId]);
  const { db, logger, close } = open();
  try {
    const seen: string[] = [];
    let running = 0;
    let overlap = 0;
    await db.forEachWorkspace(async (ws) => {
      running++;
      overlap = Math.max(overlap, running);
      await new Promise((r) => setImmediate(r));
      running--;
      seen.push(ws);
      if (ws === a.workspaceId) throw Object.assign(new Error("boom in one workspace SELECT token='s3cret'"), { code: "P2002", meta: { query: "s3cret" } });
    });
    assert.equal(overlap, 1, "one after another");
    for (const ws of mine) assert.equal(seen.filter((x) => x === ws).length, 1, `workspace ${ws} visited once`);
    assert.equal(new Set(seen).size, seen.length, "no workspace twice");
    const failures = logger.lines.filter((l) => l.level === "error" && l.message === "job failed for a workspace");
    assert.deepEqual(failures.map((f) => f.fields?.workspaceId), [a.workspaceId]);
    assert.deepEqual(failures[0]!.fields, { workspaceId: a.workspaceId, errorName: "Error", errorCode: "P2002" });
    assert.ok(!containsText(logger.lines, "boom in one workspace") && !containsText(logger.lines, "s3cret"), "the message text and what it carries are never logged");
  } finally {
    await close();
  }
});

test("standaloneCtx: two accounts of one workspace are one visit", async () => {
  const a = await makeAccount();
  accounts.push(a.id);
  const b = await prisma.account.create({ data: { workspaceId: a.workspaceId, displayName: "twin" } });
  accounts.push(b.id);
  const { db, close } = open();
  try {
    const seen: string[] = [];
    await db.forEachWorkspace(async (ws) => void seen.push(ws));
    assert.equal(seen.filter((x) => x === a.workspaceId).length, 1);
  } finally {
    await close();
  }
});

test("standaloneCtx: createPool applies timezone UTC", async () => {
  const configs: Record<string, unknown>[] = [];
  class Spy {
    constructor(config: Record<string, unknown>) {
      configs.push(config);
    }
    on() {}
    async end() {}
  }
  const { db, close } = open({ Pool: Spy as unknown as typeof pg.Pool });
  db.createPool(Spy as never);
  await close();
  assert.equal(configs.length, 2, "the shared pool and the created one");
  for (const config of configs) {
    assert.equal(config.options, "-c timezone=UTC");
    assert.equal(config.connectionString, env.databaseUrl);
  }

  // And for real: a session of either pool is at offset 0 (the dev database may call it GMT).
  const real = open();
  try {
    const own = real.db.createPool(pg.Pool);
    for (const pool of [own, real.db.pool] as pg.Pool[]) {
      const row = (await pool.query("select extract(timezone from now()) as off, current_setting('TimeZone') as name")).rows[0]!;
      assert.equal(Number(row.off), 0);
      assert.match(String(row.name), /^(UTC|GMT)$/);
    }
  } finally {
    await real.close();
  }
});

test("standaloneCtx: withWorkspace commits on success and rolls back on failure", async () => {
  const { db, close } = open();
  const auth = { userId: "u", workspaceId: "w", roles: [] };
  const table = `"${env.schema}"."accounts"`;
  const name = `${newRun("wsw")}`;
  const insert = (c: { query: Function }) => c.query(`insert into ${table} (id, display_name) values (gen_random_uuid(), $1) returning id`, [name]);
  const count = () => prisma.account.count({ where: { displayName: name } });
  try {
    const out = await db.withWorkspace(auth, async (c) => (await insert(c)).rows[0].id as string);
    accounts.push(out);
    assert.equal(await count(), 1, "committed");

    await assert.rejects(
      db.withWorkspace(auth, async (c) => {
        await insert(c);
        throw new Error("fail");
      }),
      /fail/,
    );
    assert.equal(await count(), 1, "the failed one rolled back");
    // The client went back to the pool: another query still works.
    assert.equal((await db.pool.query("select 1 as one")).rows[0]!.one, 1);
  } finally {
    await close();
  }
});

test("standaloneCtx: getAuth throws without req.user and returns {userId, workspaceId, roles: []} with it", async () => {
  for (const req of [undefined, {}, { user: undefined }]) {
    assert.throws(
      () => getAuthFromSession(req),
      (e: unknown) => e instanceof ProblemError && e.status === 401 && e.code === "unauthenticated" && (e as { hinaProblem?: boolean }).hinaProblem === true,
    );
  }
  assert.deepEqual(getAuthFromSession({ user: { id: "11111111-2222-4333-8444-555555555555", workspaceId: "66666666-2222-4333-8444-555555555555", email: "x@y.z", displayName: null, plan: "free" } }), {
    userId: "11111111-2222-4333-8444-555555555555",
    workspaceId: "66666666-2222-4333-8444-555555555555",
    roles: [],
  });
  // Nothing but req.user is read.
  assert.throws(() => getAuthFromSession({ session: { accountId: "x" }, body: { userId: "x" }, headers: { "x-user": "x" } }), ProblemError);
});

test("standaloneCtx: without req.user the authenticated middleware answers 401 through the error handler", async () => {
  const mw = createAuthenticated(getAuthFromSession);
  let status = 0;
  let body: unknown;
  const err = await new Promise<unknown>((resolve) => void mw({} as never, {} as never, (e?: unknown) => resolve(e)));
  errorHandler(err, {} as never, { headersSent: false, status: (s: number) => ((status = s), { json: (b: unknown) => (body = b) }) } as never, () => {});
  assert.equal(status, 401);
  assert.deepEqual(body, { message: "Sign in to continue.", code: "unauthenticated" });
});

test("standaloneCtx: the schema name must be safe", () => {
  assert.throws(() => createStandaloneDb({ connectionString: env.databaseUrl, schema: 'x"; drop table y; --', logger: recordingLogger() }), /invalid schema name/);
});

test("standaloneCtx: readEnv copies the module's keys and the shell's values, and defaults the rest", () => {
  const e = readEnv({
    DATABASE_URL: "postgres://u:p@h:5432/d?schema=abc",
    CRYPTO_SECRET: "s",
    AI_SERVICE_URL: "http://ai",
    CONFORMANCE_PROBE: "true",
    PORT: "4100",
    TRUST_PROXY: "1",
    SESSION_SECRET: "sess",
    REDIS_URL: "redis://r:1",
    SOMETHING_ELSE: "not passed on",
  });
  assert.equal(e.schema, "abc");
  assert.equal(e.port, 4100);
  assert.equal(e.trustProxy, 1);
  assert.equal(e.sessionSecret, "sess");
  assert.equal(e.redisUrl, "redis://r:1");
  assert.equal(e.config.AI_SERVICE_URL, "http://ai");
  assert.equal(e.config.CONFORMANCE_PROBE, "true");
  assert.equal("SOMETHING_ELSE" in e.config, false);
  assert.equal("SESSION_SECRET" in e.config, false, "the module never sees the session secret");
  const d = readEnv({});
  assert.equal(d.port, 3000);
  assert.equal(d.redisUrl, "redis://127.0.0.1:6379");
  assert.equal(d.schema, "shiori");
});
