import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../db/prisma";
import { bindDb } from "../module/db";
import { bound } from "./helpers/bootstrap";
import * as accountRepo from "../repositories/accountRepo";
import { ProblemError, type AuthInfo } from "../module/contract";
import { createAuthenticated, ensureAccount, meHandler } from "../module/auth";

// Runs against the dev database (no row-level security here: repos.rls.test.ts sweeps accountRepo.ensure under it) and
// removes the accounts it creates.
const made: string[] = [];
const fresh = (): AuthInfo => {
  const userId = randomUUID();
  made.push(userId);
  return { userId, workspaceId: randomUUID(), roles: ["member"] };
};

after(async () => {
  await prisma.account.deleteMany({ where: { id: { in: made } } });
  await prisma.$disconnect();
});

// Runs the middleware once and reports what reached next(): undefined for a pass-through, otherwise the error.
const run = async (handler: ReturnType<typeof createAuthenticated>, req: Record<string, unknown>) => {
  const err = await new Promise<unknown>((resolve) => {
    void handler(req as never, {} as never, (e?: unknown) => resolve(e));
  });
  return { req: req as { user?: Record<string, unknown> }, err };
};

const count = (ids: string[]) => prisma.account.count({ where: { id: { in: ids } } });

test("auth: first request creates the account with the host's ids", async () => {
  const auth = fresh();
  const { req, err } = await run(createAuthenticated(() => auth), {});
  assert.equal(err, undefined);
  const row = await prisma.account.findUnique({ where: { id: auth.userId } });
  assert.equal(row?.id, auth.userId);
  assert.equal(row?.workspaceId, auth.workspaceId);
  assert.deepEqual(req.user, { id: auth.userId, workspaceId: auth.workspaceId, email: null, displayName: null, plan: "free" });
});

test("auth: ten concurrent first requests create one account", async () => {
  const auth = fresh();
  const handler = createAuthenticated(() => auth);
  const results = await Promise.all(Array.from({ length: 10 }, () => run(handler, {})));
  for (const r of results) {
    assert.equal(r.err, undefined);
    assert.equal(r.req.user?.id, auth.userId);
    assert.equal(r.req.user?.workspaceId, auth.workspaceId);
  }
  assert.equal(await count([auth.userId]), 1);
});

test("auth: a loser of the create race re-reads the row instead of failing", async () => {
  // The dev database serializes the ten requests above, so also force the race: the real upsert runs (the other request's
  // row now exists) and the call still ends with the unique violation Postgres raises for the one that lost.
  const auth = fresh();
  const racing = new Proxy(bound.prisma, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop !== "account") return value;
      return new Proxy(value as object, {
        get(acc, method) {
          if (method !== "upsert") return Reflect.get(acc, method, acc);
          return async (args: never) => {
            await (acc as { upsert: (a: never) => Promise<unknown> }).upsert(args);
            throw Object.assign(new Error("Unique constraint failed on the fields: (`id`)"), { code: "P2002" });
          };
        },
      });
    },
  }) as typeof bound.prisma;
  bindDb({ prisma: racing, schema: bound.schema });
  try {
    const row = await ensureAccount(auth);
    assert.equal(row.id, auth.userId);
    assert.equal(row.workspaceId, auth.workspaceId);
  } finally {
    bindDb(bound);
  }
  assert.equal(await count([auth.userId]), 1);
});

test("auth: a second request reuses it and keeps displayName", async () => {
  const auth = fresh();
  const handler = createAuthenticated(() => auth);
  await run(handler, {});
  await prisma.account.update({ where: { id: auth.userId }, data: { displayName: "Pat", plan: "premium" } });
  const { req, err } = await run(handler, {});
  assert.equal(err, undefined);
  assert.equal(req.user?.displayName, "Pat");
  assert.equal(req.user?.plan, "premium");
  const again = await ensureAccount(auth);
  assert.equal(again.displayName, "Pat");
  assert.equal(await count([auth.userId]), 1);
});

test("auth: userId or workspaceId in body, query or headers is ignored", async () => {
  const auth = fresh();
  const other = fresh();
  const evil = {
    headers: { "x-hina-user": other.userId, "x-hina-workspace": other.workspaceId, "x-user-id": other.userId },
    body: { userId: other.userId, workspaceId: other.workspaceId, id: other.userId },
    query: { userId: other.userId, workspaceId: other.workspaceId },
    params: { userId: other.userId },
  };
  const { req, err } = await run(createAuthenticated(() => auth), evil);
  assert.equal(err, undefined);
  assert.equal(req.user?.id, auth.userId);
  assert.equal(req.user?.workspaceId, auth.workspaceId);
  assert.equal(await count([other.userId]), 0, "the id in the request was never created");
});

test("auth: getAuth throwing reaches next(err) and nothing is created", async () => {
  const before = await prisma.account.count();
  const problem = new ProblemError(401, "unauthenticated", "no identity");
  const { req, err } = await run(
    createAuthenticated(() => {
      throw problem;
    }),
    {},
  );
  assert.equal(err, problem);
  assert.equal(req.user, undefined);
  assert.equal(await prisma.account.count(), before);
});

test("auth: ids that are not uuids reach next(err) as a problem, never a database error", async () => {
  const before = await prisma.account.count();
  for (const bad of [
    { userId: "not-a-uuid", workspaceId: randomUUID(), roles: [] },
    { userId: randomUUID(), workspaceId: "ws-1", roles: [] },
    { userId: "'; drop table accounts;--", workspaceId: randomUUID(), roles: [] },
  ]) {
    const { req, err } = await run(createAuthenticated(() => bad), {});
    assert.ok(err instanceof ProblemError, String(err));
    assert.equal((err as ProblemError).status, 401);
    assert.equal(req.user, undefined);
  }
  assert.equal(await prisma.account.count(), before);
});

test("auth: an account id that belongs to another workspace is refused and left alone", async () => {
  const auth = fresh();
  await ensureAccount(auth);
  const intruder = { ...auth, workspaceId: randomUUID() };
  const { req, err } = await run(createAuthenticated(() => intruder), {});
  assert.ok(err instanceof ProblemError);
  assert.equal((err as ProblemError).status, 403);
  assert.equal(req.user, undefined);
  assert.equal((await prisma.account.findUnique({ where: { id: auth.userId } }))?.workspaceId, auth.workspaceId);
});

test("auth: createAuthenticated never reads req.session", async () => {
  const auth = fresh();
  const trap = new Proxy(
    {},
    {
      get() {
        throw new Error("req.session was read");
      },
      has() {
        throw new Error("req.session was read");
      },
    },
  );
  const { req, err } = await run(createAuthenticated(() => auth), { session: trap, user: { id: "forged" } });
  assert.equal(err, undefined);
  assert.equal(req.user?.id, auth.userId);
});

test("auth: a getAuth that returns a forged accountId in the session still wins over it", async () => {
  const auth = fresh();
  const { req } = await run(createAuthenticated(() => auth), { session: { accountId: randomUUID() } });
  assert.equal(req.user?.id, auth.userId);
});

const respond = () => {
  const out: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      return res;
    },
  };
  return { res, out };
};

test("GET /api/me returns { user: { id, workspaceId, email: null, displayName, plan } } for a signed-in caller", async () => {
  const auth = fresh();
  const handler = createAuthenticated(() => auth);
  const { req } = await run(handler, {});
  await prisma.account.update({ where: { id: auth.userId }, data: { displayName: "Sam" } });
  const signedIn = (await run(handler, {})).req;
  assert.ok(req.user);
  const { res, out } = respond();
  const next = (e?: unknown) => assert.fail(`unexpected next(${String(e)})`);
  await meHandler(signedIn as never, res as never, next as never);
  assert.deepEqual(out.body, {
    user: { id: auth.userId, workspaceId: auth.workspaceId, email: null, displayName: "Sam", plan: "free" },
  });
});

test("GET /api/me uses the name Hina sends, without storing it", async () => {
  const auth: AuthInfo = { ...fresh(), displayName: "Asha" };
  const { req } = await run(createAuthenticated(() => auth), {});
  const { res, out } = respond();
  await meHandler(req as never, res as never, ((e?: unknown) => assert.fail(String(e))) as never);
  assert.deepEqual(out.body, {
    user: { id: auth.userId, workspaceId: auth.workspaceId, email: null, displayName: "Asha", plan: "free" },
  });
  assert.equal((await prisma.account.findUnique({ where: { id: auth.userId } }))?.displayName, null);
});

test("auth: Hina's name wins over the account row's; without one the row's name is used", async () => {
  const auth = fresh();
  await ensureAccount(auth);
  await prisma.account.update({ where: { id: auth.userId }, data: { displayName: "Old" } });
  const named = await run(createAuthenticated(() => ({ ...auth, displayName: "New" })), {});
  assert.equal(named.req.user?.displayName, "New");
  const unnamed = await run(createAuthenticated(() => auth), {});
  assert.equal(unnamed.req.user?.displayName, "Old");
});

test("GET /api/me without a signed-in caller reaches next(err) as a 401 problem", async () => {
  const { res, out } = respond();
  let got: unknown;
  await meHandler({} as never, res as never, ((e?: unknown) => (got = e)) as never);
  assert.ok(got instanceof ProblemError);
  assert.equal((got as ProblemError).status, 401);
  assert.equal(out.body, undefined);
});

test("accountRepo.ensure: creates { id, workspaceId } only and is idempotent", async () => {
  const auth = fresh();
  const a = await accountRepo.ensure(auth.userId, auth.workspaceId);
  const b = await accountRepo.ensure(auth.userId, auth.workspaceId);
  assert.equal(a.id, b.id);
  assert.equal(a.displayName, null);
  assert.equal(a.plan, "free");
  await assert.rejects(() => accountRepo.ensure(auth.userId, randomUUID()), accountRepo.AccountWorkspaceMismatch);
  await assert.rejects(() => accountRepo.ensure("nope", auth.workspaceId), /uuid/i);
});
