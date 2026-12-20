import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { Server } from "node:http";
import express, { type RequestHandler, type Router } from "express";
import { prisma } from "../db/prisma";
import { config } from "../config";
import { createApp } from "../app";
import { errorHandler } from "../middlewares/errorHandler";
import { createShioriRouter } from "../module/router";
import { createAuthenticated, meHandler } from "../module/auth";
import { ProblemError } from "../module/contract";
import { setEmailQueue } from "../queue/emailQueue";
import type { AuthRequest } from "../types/express";
import { setMailTransport } from "../services/mailer";
import { FakeQueue, captureMail, cleanupAccounts, listen, makeAccount, newRun, signIn } from "./helpers/fakes";

// The routes of the shared router, standalone and the way Hina mounts it. Runs against the dev database; accounts made
// here are deleted afterwards. The queue is a fake, so nothing needs Redis.
const run = newRun("m");
const accounts: string[] = [];
const servers: Server[] = [];

beforeEach(() => {
  captureMail();
  setEmailQueue(new FakeQueue());
});

after(async () => {
  setEmailQueue(null);
  setMailTransport(null);
  for (const s of servers) s.close();
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

const serve = async (app: http.RequestListener) => {
  const server = http.createServer(app);
  servers.push(server);
  return listen(server);
};

let n = 0;
const standalone = async (opts: Parameters<typeof createApp>[0] = {}) => {
  const { app } = createApp({ rateLimit: false, ...opts });
  const base = await serve(app);
  const s = await signIn(() => base, `${run}-${n++}@test.local`);
  accounts.push(s.accountId);
  return { base, ...s };
};

// ---------- createApp answers every route it answered before ----------
//
// The table was captured from the route files (every router.get/post/put/delete under src/routes, with its mount prefix)
// BEFORE the shared router existed: status and body for a caller with no session, and for a signed-in account with no
// mailboxes (path ids are a foreign uuid). Redirects are compared without their query string. It is a literal, not
// generated from the code under test, so a moved, dropped or re-guarded route fails here.
const FRONT = config.frontendUrl;
const ME = "ME";
type Expect = { status: number; json?: unknown; redirect?: string };
const ROUTES: { method: string; path: string; html?: boolean; unauth: Expect; auth: Expect }[] = [
  { method: "GET", path: "/", unauth: { status: 200 }, auth: { status: 200 } },
  { method: "GET", path: "/api/auth/verify", unauth: { status: 302, redirect: FRONT + "/auth/login" }, auth: { status: 302, redirect: FRONT + "/auth/login" } },
  { method: "GET", path: "/api/auth/me", unauth: { status: 401, json: {"user":null} }, auth: { status: 200, json: ME } },
  { method: "GET", path: "/api/auth/google", unauth: { status: 302, redirect: "https://accounts.google.com/o/oauth2/v2/auth" }, auth: { status: 302, redirect: "https://accounts.google.com/o/oauth2/v2/auth" } },
  { method: "GET", path: "/api/auth/google/callback", unauth: { status: 302, redirect: FRONT + "/auth/login" }, auth: { status: 302, redirect: FRONT + "/auth/login" } },
  { method: "GET", path: "/api/connections", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 200, json: [] } },
  { method: "GET", path: "/api/connections/google/start", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 302, redirect: "https://accounts.google.com/o/oauth2/v2/auth" } },
  { method: "GET", path: "/api/connections/google/callback", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 302, redirect: FRONT + "/settings" } },
  { method: "POST", path: "/api/connections/11111111-2222-4333-8444-555555555555/reconnect", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "DELETE", path: "/api/connections/11111111-2222-4333-8444-555555555555", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "POST", path: "/api/email/process-user", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 400, json: {"message":"No connected mailbox"} } },
  { method: "POST", path: "/api/email/process-custom", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 400, json: {"message":"Missing required fields"} } },
  { method: "POST", path: "/api/email/process-bulk", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 400, json: {"message":"No connected mailbox"} } },
  { method: "GET", path: "/api/email/job-status", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 200, json: {"jobs":[]} } },
  { method: "POST", path: "/api/email/cancel-job", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "GET", path: "/api/email/stats", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 200, json: {"totalProcessed":0,"processedToday":0,"lastProcessedAt":null,"lastRunAt":null,"lastManualRunAt":null,"lastActivityAt":null,"lastActivityCount":0} } },
  { method: "GET", path: "/api/email/dashboard", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 200, json: {"totalProcessed":0,"processedToday":0,"labels":[],"activeLabels":0} } },
  { method: "GET", path: "/api/email/list", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 200, json: {"data":[],"pagination":{"total":0,"page":1,"limit":20,"totalPages":0}} } },
  { method: "GET", path: "/api/email/overview", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 200, json: {"totalEmailsFetched":0,"totalProcessed":0,"totalUnprocessed":0,"skipped":[]} } },
  { method: "POST", path: "/api/email/archiveall", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 200, json: {"success":true,"archived":0,"skipped":0} } },
  { method: "GET", path: "/api/email/11111111-2222-4333-8444-555555555555/11111111-2222-4333-8444-555555555555", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "POST", path: "/api/email/11111111-2222-4333-8444-555555555555/11111111-2222-4333-8444-555555555555/mark-important", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "POST", path: "/api/email/11111111-2222-4333-8444-555555555555/11111111-2222-4333-8444-555555555555/unmark-important", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "POST", path: "/api/email/11111111-2222-4333-8444-555555555555/11111111-2222-4333-8444-555555555555/suggest-reply", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "POST", path: "/api/email/11111111-2222-4333-8444-555555555555/11111111-2222-4333-8444-555555555555/reply-draft", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "POST", path: "/api/email/11111111-2222-4333-8444-555555555555/11111111-2222-4333-8444-555555555555/archive", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "POST", path: "/api/email/11111111-2222-4333-8444-555555555555/11111111-2222-4333-8444-555555555555/unarchive", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "GET", path: "/api/labels", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 200, json: [] } },
  { method: "POST", path: "/api/labels", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 400, json: {"message":"name must be 1 to 60 characters"} } },
  { method: "PUT", path: "/api/labels/11111111-2222-4333-8444-555555555555", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 400, json: {"message":"name must be 1 to 60 characters"} } },
  { method: "DELETE", path: "/api/labels/11111111-2222-4333-8444-555555555555", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "PUT", path: "/api/labels/11111111-2222-4333-8444-555555555555/connections/11111111-2222-4333-8444-555555555555", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 400, json: {"message":"optedOut must be true or false"} } },
  { method: "GET", path: "/api/schedule/11111111-2222-4333-8444-555555555555", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "PUT", path: "/api/schedule/11111111-2222-4333-8444-555555555555", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 404, json: {"message":"Not found"} } },
  { method: "GET", path: "/api/tags/suggestions", unauth: { status: 401, json: {"message":"Unauthorized"} }, auth: { status: 400, json: {"message":"Keyword required"} } },
  { method: "GET", path: "/api/connections/google/start", html: true, unauth: { status: 302, redirect: FRONT + "/auth/login" }, auth: { status: 302, redirect: "https://accounts.google.com/o/oauth2/v2/auth" } },
  { method: "GET", path: "/api/does-not-exist", unauth: { status: 404 }, auth: { status: 404 } },
];

test("router: createApp answers every route it answered before", async () => {
  const { base, cookie, accountId } = await standalone();
  const hit = async (r: (typeof ROUTES)[number], withCookie: boolean) => {
    const res = await fetch(base + r.path, {
      method: r.method,
      redirect: "manual",
      headers: {
        ...(r.method !== "GET" ? { "content-type": "application/json" } : {}),
        ...(r.html ? { accept: "text/html" } : {}),
        ...(withCookie ? { cookie } : {}),
      },
      body: r.method !== "GET" ? "{}" : undefined,
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json, location: (res.headers.get("location") ?? "").split("?")[0] };
  };
  for (const r of ROUTES) {
    for (const [who, expected] of [
      ["no session", r.unauth],
      ["signed in", r.auth],
    ] as const) {
      const got = await hit(r, who === "signed in");
      const label = `${r.method} ${r.path}${r.html ? " (html)" : ""} ${who}`;
      assert.equal(got.status, expected.status, `${label}: status`);
      if (expected.redirect !== undefined) assert.equal(got.location, expected.redirect, `${label}: redirect`);
      if (expected.json === ME) {
        assert.equal((got.json as any).user.id, accountId, `${label}: body`);
      } else if (expected.json !== undefined) {
        assert.deepEqual(got.json, expected.json, `${label}: body`);
      }
    }
  }
  // 401 bodies are the ones the guards always sent.
  assert.deepEqual((await hit(ROUTES.find((r) => r.path === "/api/email/stats")!, false)).json, { message: "Unauthorized" });
  assert.deepEqual((await hit(ROUTES.find((r) => r.path === "/api/auth/me")!, false)).json, { user: null });
});

// ---------- the shared router ----------

const stubUser = (id: string, workspaceId: string): RequestHandler => (req, _res, next) => {
  (req as AuthRequest).user = { id, workspaceId, email: null, displayName: null, plan: "free" } as AuthRequest["user"];
  next();
};

const bare = async (authenticated: RequestHandler, opts: { tags?: boolean } = {}) => {
  const app = express();
  app.use(express.json());
  app.use(createShioriRouter({ authenticated, ...opts }));
  return serve(app);
};

test("router: the shared router holds no /api/auth route, no session route and no /google/start, /google/callback, /:id/reconnect", async () => {
  const account = await makeAccount();
  accounts.push(account.id);
  const base = await bare(stubUser(account.id, account.workspaceId), { tags: true });
  for (const [method, path] of [
    ["GET", "/api/auth/me"],
    ["POST", "/api/auth/login"],
    ["POST", "/api/auth/logout"],
    ["GET", "/api/auth/google"],
    ["GET", "/api/connections/google/start"],
    ["GET", "/api/connections/google/callback"],
    ["POST", `/api/connections/${randomUUID()}/reconnect`],
  ] as const) {
    const res = await fetch(base + path, { method, redirect: "manual", headers: { "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
    // Express's own 404 (HTML), not a Shiori answer: nothing in the router matched.
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.match(await res.text(), /Cannot (GET|POST)/, `${method} ${path}`);
  }
  // ...while the routes it does own answer.
  assert.equal((await fetch(`${base}/api/connections`)).status, 200);
  assert.equal((await fetch(`${base}/api/tags/suggestions`)).status, 400);
  assert.equal((await fetch(`${base}/api/me`)).status, 200);
});

test("router: createShioriRouter mounted alone with a stub authenticated middleware serves /api/email/stats", async () => {
  const account = await makeAccount();
  accounts.push(account.id);
  const base = await bare(stubUser(account.id, account.workspaceId));
  const res = await fetch(`${base}/api/email/stats`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    totalProcessed: 0, processedToday: 0, lastProcessedAt: null, lastRunAt: null, lastManualRunAt: null, lastActivityAt: null, lastActivityCount: 0,
  });
  // Without the tags option there is no tag route.
  assert.equal((await fetch(`${base}/api/tags/suggestions`)).status, 404);
  // The authenticated middleware really guards: one that refuses stops the request.
  const closed = await bare((_req, res) => void res.status(401).json({ no: true }));
  for (const p of ["/api/email/stats", "/api/connections", "/api/labels", `/api/schedule/${randomUUID()}`, "/api/me", "/api/email/job-status"]) {
    assert.equal((await fetch(closed + p)).status, 401, p);
  }
});

type Layer = { name: string; handle: { stack?: Layer[]; length: number }; route?: unknown };
const walk = (router: Router): Layer[] => {
  const out: Layer[] = [];
  for (const layer of (router as unknown as { stack: Layer[] }).stack) {
    out.push(layer);
    if (!layer.route && layer.name === "router" && layer.handle.stack) out.push(...walk(layer.handle as unknown as Router));
  }
  return out;
};

test("router: no body parser, CORS, helmet, rate limiter or error handler is installed by createShioriRouter", () => {
  const stub: RequestHandler = function stubAuthenticated(_req, _res, next) {
    next();
  };
  const limiter: RequestHandler = function stubLimiter(_req, _res, next) {
    next();
  };
  const router = createShioriRouter({ authenticated: stub, tags: true, replyLimiters: { suggestLimiter: limiter, draftLimiter: limiter } });
  const layers = walk(router);
  assert.ok(layers.length > 5);
  for (const layer of layers) {
    if (layer.route) continue;
    // Router-level layers are only sub-routers and the injected authenticated middleware.
    assert.ok(layer.name === "router" || layer.name === "stubAuthenticated", `unexpected router-level layer "${layer.name}"`);
    assert.notEqual(layer.handle.length, 4, "an error handler is installed");
  }
  // Nothing installs itself inside the route stacks either: no parser, cors, helmet, limiter or error handler.
  const banned = /jsonParser|urlencodedParser|rawParser|textParser|corsMiddleware|helmet|rateLimit|expressRateLimit|errorHandler|session/i;
  for (const layer of layers) {
    const route = layer.route as { stack?: { name: string; handle: { length: number } }[] } | undefined;
    for (const h of route?.stack ?? []) {
      assert.doesNotMatch(h.name, banned, `route handler ${h.name}`);
      assert.notEqual(h.handle.length, 4, `error handler on a route: ${h.name}`);
    }
  }
});

test("router: GET /api/me is the same in createApp (session) and a bare router (stub auth)", async () => {
  const { base, c, accountId } = await standalone();
  const inApp = await c.get("/api/me");
  assert.equal(inApp.status, 200);
  assert.equal(inApp.json.user.id, accountId);
  assert.deepEqual(Object.keys(inApp.json.user).sort(), ["displayName", "email", "id", "plan", "workspaceId"]);
  const u = inApp.json.user;
  const alone = await bare(stubUser(u.id, u.workspaceId));
  const res = await fetch(`${alone}/api/me`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { user: { ...u, email: null } });
  // Standalone still refuses a caller with no session, with the usual body.
  const anon = await fetch(`${base}/api/me`);
  assert.equal(anon.status, 401);
  assert.deepEqual(await anon.json(), { message: "Unauthorized" });
});

test("router: createApp mounts options.router instead of the default one", async () => {
  const custom = express.Router();
  custom.get("/api/custom", (_req, res) => void res.json({ custom: true }));
  const { base, c } = await standalone({ router: custom });
  assert.deepEqual((await c.get("/api/custom")).json, { custom: true });
  // The standalone guards and auth routes stay; the default Shiori routes are gone.
  assert.equal((await c.get("/api/auth/me")).status, 200);
  assert.equal((await c.get("/api/email/stats")).status, 404);
  assert.equal((await fetch(`${base}/api/email/stats`)).status, 401);
});

// ---------- identity failures through the standalone error handler ----------

const problemApp = (router: Router) => {
  const app = express();
  app.use(router);
  app.use(errorHandler);
  return serve(app);
};

test("router: errorHandler keeps the status of a ProblemError and answers { message, code }", async () => {
  const router = express.Router();
  router.get("/forbidden", () => {
    throw new ProblemError(403, "workspace_mismatch", "This account belongs to another workspace.");
  });
  router.get("/title-only", () => {
    throw new ProblemError(404, "gone", undefined, "Gone away");
  });
  // Duck-typed: any object with hinaProblem === true counts.
  router.get("/duck", (_req, _res, next) => next({ hinaProblem: true, status: 401, code: "unauthenticated", detail: "Sign in." }));
  // 5xx is never passed through, and a bare 4xx without the marker is not honoured either.
  router.get("/five", (_req, _res, next) => next(new ProblemError(502, "upstream", "secret upstream detail")));
  router.get("/unmarked", (_req, _res, next) => next({ status: 403, code: "x", message: "leak" }));
  const base = await problemApp(router);
  const get = async (p: string) => {
    const res = await fetch(base + p);
    return { status: res.status, json: await res.json() };
  };
  assert.deepEqual(await get("/forbidden"), { status: 403, json: { message: "This account belongs to another workspace.", code: "workspace_mismatch" } });
  assert.deepEqual(await get("/title-only"), { status: 404, json: { message: "Gone away", code: "gone" } });
  assert.deepEqual(await get("/duck"), { status: 401, json: { message: "Sign in.", code: "unauthenticated" } });
  assert.deepEqual(await get("/five"), { status: 500, json: { message: "Something went wrong" } });
  assert.deepEqual(await get("/unmarked"), { status: 500, json: { message: "Something went wrong" } });
});

test("router: createAuthenticated failures are 401 and 403 in standalone, not 500", async () => {
  const account = await makeAccount();
  accounts.push(account.id);
  const wrongIds = express.Router();
  wrongIds.get("/x", createAuthenticated(() => ({ userId: "nope", workspaceId: "nope", roles: [] })), meHandler);
  const mismatch = express.Router();
  mismatch.get("/x", createAuthenticated(() => ({ userId: account.id, workspaceId: randomUUID(), roles: [] })), meHandler);
  const a = await fetch((await problemApp(wrongIds)) + "/x");
  assert.equal(a.status, 401);
  assert.deepEqual(await a.json(), { message: "The request carries no valid identity.", code: "unauthenticated" });
  const b = await fetch((await problemApp(mismatch)) + "/x");
  assert.equal(b.status, 403);
  assert.deepEqual(await b.json(), { message: "This account belongs to another workspace.", code: "workspace_mismatch" });
});
