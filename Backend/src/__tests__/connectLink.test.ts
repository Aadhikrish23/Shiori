import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto, { randomUUID } from "node:crypto";
import http from "node:http";
import type { Server } from "node:http";
import express, { type RequestHandler } from "express";
// The session routes the shared router file also declares need express-session's Request typing in this file's program.
import type {} from "express-session";
import { prisma } from "../db/prisma";
import * as connectionRepo from "../repositories/connectionRepo";
import { decrypt } from "../utils/crypto";
import { bindRuntime, runtime, type Logger } from "../module/runtime";
import type { AuthInfo } from "../module/contract";
import { createShioriRouter } from "../module/router";
import { errorHandler } from "../middlewares/errorHandler";
import type { AuthRequest } from "../types/express";
import {
  CONNECT_STATE_TTL_MS,
  EMAIL_SCOPE,
  GMAIL_SCOPE,
  setGoogleConnectClient,
  type GoogleConnectClient,
  type GoogleConnectResult,
} from "../services/connectionService";
import { completeLink, startLink } from "../services/connectLink";
import { cleanupAccounts, listen, makeAccount, makeConnection, newRun } from "./helpers/fakes";
import { createScratch, failInCiWithoutRls, rlsAvailable, rlsSkipReason, type Scratch } from "./helpers/rls";

// The stateless Gmail connect (module mode): a signed state instead of a session. Google is a stub, time is a fake clock,
// the logger records everything. Runs against the dev database; accounts made here are deleted afterwards.
const skip = rlsAvailable() ? false : rlsSkipReason;
failInCiWithoutRls("connectLink");

const run = newRun("cl");
const accounts: string[] = [];
const servers: Server[] = [];

// ---- clock, recording logger, Google stub ----
const clock = { t: Date.now() };
const logged: unknown[] = [];
const recorder = (): Logger => ({
  info: (m, f) => void logged.push([m, f]),
  warn: (m, f) => void logged.push([m, f]),
  error: (m, f) => void logged.push([m, f]),
  child: () => recorder(),
});
const originalRuntime = runtime();
bindRuntime({ ...originalRuntime, logger: recorder(), now: () => new Date(clock.t) });

const stub = { calls: [] as string[], next: null as GoogleConnectResult | Error | null };
const google: GoogleConnectClient = {
  async exchangeCode(code) {
    stub.calls.push(code);
    if (stub.next instanceof Error) throw stub.next;
    return stub.next!;
  },
  async revoke() {},
};
setGoogleConnectClient(google);

const grant = (email: string, over: Partial<GoogleConnectResult> = {}): GoogleConnectResult => ({
  accessToken: `access-${email}`,
  refreshToken: `refresh-${email}`,
  grantedScopes: [GMAIL_SCOPE, EMAIL_SCOPE],
  email,
  emailVerified: true,
  ...over,
});

let mailboxN = 0;
const mailbox = () => `${run}-${mailboxN++}@link.test`;

const newAuth = async (): Promise<AuthInfo> => {
  const a = await makeAccount();
  accounts.push(a.id);
  return { userId: a.id, workspaceId: a.workspaceId, roles: [] };
};

const stateOf = (url: string) => new URL(url).searchParams.get("state")!;
const linked = async (auth: AuthInfo, reconnectId?: string) => {
  const r = await startLink(auth, reconnectId);
  assert.ok(r);
  return stateOf(r.url);
};

// The signing scheme from the contract, rebuilt here so forged states can be made: HKDF-SHA256(cryptoSecret, info), HMAC-SHA256.
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const sign = (payload: unknown, secret = runtime().settings.cryptoSecret) => {
  const key = Buffer.from(crypto.hkdfSync("sha256", Buffer.from(secret), Buffer.alloc(0), "shiori/connect-state", 32));
  const body = b64(JSON.stringify(payload));
  return `${body}.${b64(crypto.createHmac("sha256", key).update(body).digest())}`;
};
const claimsOf = (state: string) => JSON.parse(Buffer.from(state.split(".")[0], "base64url").toString());

beforeEach(() => {
  stub.calls = [];
  stub.next = null;
  logged.length = 0;
  clock.t = Date.now();
});

after(async () => {
  bindRuntime(originalRuntime);
  setGoogleConnectClient(null);
  for (const s of servers) s.close();
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

const REFUSED = { error: "state" } as const;

// ---------- link ----------

test("link: the URL asks for gmail.modify + userinfo.email, offline, consent, and carries a signed state", async () => {
  const auth = await newAuth();
  const r = await startLink(auth);
  assert.ok(r);
  const u = new URL(r.url);
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("scope"), `${GMAIL_SCOPE} ${EMAIL_SCOPE}`);
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("prompt"), "consent");
  assert.equal(u.searchParams.get("include_granted_scopes"), "false");
  assert.equal(u.searchParams.get("redirect_uri"), runtime().settings.googleConnectRedirectUri);
  assert.equal(u.searchParams.get("client_id"), runtime().settings.googleClientId);

  const state = stateOf(r.url);
  assert.match(state, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const claims = claimsOf(state);
  assert.equal(claims.v, 1);
  assert.equal(claims.uid, auth.userId);
  assert.equal(claims.wid, auth.workspaceId);
  assert.equal(claims.iat, clock.t);
  assert.match(claims.nonce, /^[A-Za-z0-9_-]{16,}$/);
  assert.equal("rid" in claims, false);
  // The signature is HMAC-SHA256 under an HKDF subkey: it is not the raw secret and not a plain hash of the payload.
  assert.equal(sign(claims), state);
  assert.notEqual(await linked(auth), state, "every link has its own nonce");
});

test("link: reconnect of a connection the caller does not own is 404, nothing signed", async () => {
  const mine = await newAuth();
  const theirs = await newAuth();
  const theirConnection = await makeConnection(theirs.userId, mailbox());
  assert.equal(await startLink(mine, theirConnection.id), null);
  assert.equal(await startLink(mine, randomUUID()), null);
  assert.equal(await startLink(mine, "not-a-uuid"), null);
  // The owner gets a state that names the connection.
  const own = await startLink(theirs, theirConnection.id);
  assert.ok(own);
  assert.equal(claimsOf(stateOf(own.url)).rid, theirConnection.id);
});

// ---------- complete: state checks ----------

test("complete: a state signed for user A is refused for user B, and for A in another workspace", async () => {
  const a = await newAuth();
  const b = await newAuth();
  stub.next = grant(mailbox());
  const state = await linked(a);
  assert.deepEqual(await completeLink(b, "code", state), REFUSED);
  assert.deepEqual(await completeLink({ ...a, workspaceId: randomUUID() }, "code", state), REFUSED);
  assert.deepEqual(stub.calls, [], "nothing was exchanged");
  // The rightful caller can still use it.
  assert.ok("connectionId" in (await completeLink(a, "code", state)));
});

test("complete: expired (10 min + 1 ms), tampered, truncated and wrong-version states are refused before any code is exchanged", async () => {
  const a = await newAuth();
  stub.next = grant(mailbox());
  const claims = { v: 1, uid: a.userId, wid: a.workspaceId, nonce: "n".repeat(22), iat: clock.t };

  const good = await linked(a);
  const [payload, sig] = good.split(".");
  const flip = (s: string) => (s[0] === "A" ? "B" : "A") + s.slice(1);
  const forged = [
    ["empty", ""],
    ["no dot", payload],
    ["two dots", `${payload}.${sig}.x`],
    ["tampered payload", `${flip(payload)}.${sig}`],
    ["tampered signature", `${payload}.${flip(sig)}`],
    ["swapped halves", `${sig}.${payload}`],
    ["truncated signature", good.slice(0, -3)],
    ["truncated payload", good.slice(5)],
    ["cut in half", good.slice(0, good.length >> 1)],
    ["empty signature", `${payload}.`],
    ["multibyte signature of equal length", `${payload}.${"é".repeat(sig.length >> 1)}`],
    ["wrong version, validly signed", sign({ ...claims, v: 2 })],
    ["missing version, validly signed", sign({ ...claims, v: undefined })],
    ["signed with another secret", sign(claims, "x".repeat(32))],
    ["signed for another user", sign({ ...claims, uid: randomUUID() })],
    ["payload that is not JSON, validly signed", (() => {
      const key = Buffer.from(crypto.hkdfSync("sha256", Buffer.from(runtime().settings.cryptoSecret), Buffer.alloc(0), "shiori/connect-state", 32));
      const body = b64("not json");
      return `${body}.${b64(crypto.createHmac("sha256", key).update(body).digest())}`;
    })()],
    ["iat in the future, validly signed", sign({ ...claims, iat: clock.t + 60_000 })],
    ["iat not a number, validly signed", sign({ ...claims, iat: "now" })],
    ["oversized", "a".repeat(5000)],
  ] as const;
  for (const [name, state] of forged) {
    assert.deepEqual(await completeLink(a, "code", state), REFUSED, name);
  }
  // Tampered with a mutated field that keeps the old signature.
  const mutated = b64(JSON.stringify({ ...claimsOf(good), uid: randomUUID() }));
  assert.deepEqual(await completeLink(a, "code", `${mutated}.${sig}`), REFUSED, "mutated claims, old signature");

  // 10 minutes + 1 ms is too late; exactly 10 minutes is still fine.
  clock.t += CONNECT_STATE_TTL_MS + 1;
  assert.deepEqual(await completeLink(a, "code", good), REFUSED, "expired");
  assert.deepEqual(stub.calls, [], "no code was ever exchanged");
  clock.t -= 1;
  assert.ok("connectionId" in (await completeLink(a, "code", good)), "at the limit it is still valid");
  assert.equal(stub.calls.length, 1);
});

// ---------- complete: storing ----------

test("complete: valid state creates the connection with encrypted tokens and returns its id", async () => {
  const a = await newAuth();
  const address = mailbox();
  stub.next = grant(address.toUpperCase());
  const r = await completeLink(a, "the-code", await linked(a));
  assert.ok("connectionId" in r);
  assert.deepEqual(stub.calls, ["the-code"]);
  const row = await connectionRepo.findOwned(a.userId, r.connectionId);
  assert.ok(row);
  assert.equal(row.address, address.toLowerCase());
  assert.equal(row.provider, "gmail");
  assert.equal(row.workspaceId, a.workspaceId);
  assert.notEqual(row.accessToken, `access-${address.toUpperCase()}`);
  assert.notEqual(row.refreshToken, `refresh-${address.toUpperCase()}`);
  assert.equal(decrypt(row.accessToken), `access-${address.toUpperCase()}`);
  assert.equal(decrypt(row.refreshToken), `refresh-${address.toUpperCase()}`);
});

test("complete: reconnect updates tokens and reactivates, a different address is address_mismatch", async () => {
  const a = await newAuth();
  const address = mailbox();
  const existing = await makeConnection(a.userId, address);
  await connectionRepo.markNeedsReconnect(existing.id);

  stub.next = grant(mailbox());
  assert.deepEqual(await completeLink(a, "c1", await linked(a, existing.id)), { error: "address_mismatch" });
  let row = await connectionRepo.findOwned(a.userId, existing.id);
  assert.equal(decrypt(row!.accessToken), "access", "tokens are untouched by a refused reconnect");
  assert.equal(row!.status, "needs_reconnect");

  stub.next = grant(address.toUpperCase());
  assert.deepEqual(await completeLink(a, "c2", await linked(a, existing.id)), { connectionId: existing.id });
  row = await connectionRepo.findOwned(a.userId, existing.id);
  assert.equal(decrypt(row!.accessToken), `access-${address.toUpperCase()}`);
  assert.equal(decrypt(row!.refreshToken), `refresh-${address.toUpperCase()}`);
  assert.equal(row!.status, "active");

  // A reconnect target deleted between link and complete is not_found.
  const gone = await makeConnection(a.userId, mailbox());
  const state = await linked(a, gone.id);
  await connectionRepo.remove(a.userId, gone.id);
  assert.deepEqual(await completeLink(a, "c3", state), { error: "not_found" });
});

test("complete: the same address twice, or in another account of the same install, is already_connected", async () => {
  const a = await newAuth();
  const b = await newAuth();
  const address = mailbox();
  stub.next = grant(address);
  assert.ok("connectionId" in (await completeLink(a, "c1", await linked(a))));
  assert.deepEqual(await completeLink(a, "c2", await linked(a)), { error: "already_connected" });
  assert.deepEqual(await completeLink(b, "c3", await linked(b)), { error: "already_connected" });
  assert.deepEqual(await connectionRepo.listByAccount(b.userId), []);
});

test("complete: the same address in another workspace connects (row-level security)", { skip }, async () => {
  const s: Scratch = await createScratch();
  try {
    const mk = async (workspaceId: string): Promise<AuthInfo> => {
      const userId = randomUUID();
      await s.admin.query(`insert into "${s.schema}"."accounts" (id, workspace_id, display_name) values ($1, $2, 'x')`, [userId, workspaceId]);
      return { userId, workspaceId, roles: [] };
    };
    const wsA = randomUUID();
    const wsB = randomUUID();
    const a = await mk(wsA);
    const a2 = await mk(wsA);
    const b = await mk(wsB);
    const address = mailbox();
    stub.next = grant(address);
    const inA = await s.as(wsA, async () => completeLink(a, "c1", await linked(a)));
    const inB = await s.as(wsB, async () => completeLink(b, "c2", await linked(b)));
    assert.ok("connectionId" in inA && "connectionId" in inB);
    assert.notEqual(inA.connectionId, inB.connectionId);
    // Inside one workspace it is still a duplicate.
    assert.deepEqual(await s.as(wsA, async () => completeLink(a2, "c3", await linked(a2))), { error: "already_connected" });
    // A reconnect target in another workspace is invisible: null, not an error that tells it exists.
    assert.equal(await s.as(wsB, () => startLink(b, inA.connectionId)), null);
    const rows = await s.admin.query(`select workspace_id from "${s.schema}"."connections" where provider_account_id = $1 order by workspace_id`, [address.toLowerCase()]);
    assert.deepEqual(rows.rows.map((r) => r.workspace_id).sort(), [wsA, wsB].sort());
  } finally {
    await s.dispose();
  }
});

test("complete: no refresh token / missing scope / unverified email / Google failure give their ConnectError codes", async () => {
  const a = await newAuth();
  const mb = mailbox();
  const attempt = async (g: GoogleConnectResult | Error, code = "the-code") => {
    stub.next = g;
    return completeLink(a, code, await linked(a));
  };
  assert.deepEqual(await attempt(grant(mb, { refreshToken: undefined })), { error: "no_refresh_token" });
  assert.deepEqual(await attempt(grant(mb, { grantedScopes: [EMAIL_SCOPE] })), { error: "missing_scope" });
  assert.deepEqual(await attempt(grant(mb, { emailVerified: false })), { error: "email_unverified" });
  assert.deepEqual(await attempt(grant(mb, { email: "   " })), { error: "email_unverified" });
  assert.deepEqual(await attempt(new Error("boom")), { error: "google_failed" });
  // An empty code is refused after the state checked out, without calling Google.
  stub.calls = [];
  assert.deepEqual(await attempt(grant(mb), ""), { error: "google_failed" });
  assert.deepEqual(stub.calls, []);
  assert.deepEqual(await connectionRepo.listByAccount(a.userId), []);
});

test("complete: nothing about the code, state, tokens or scopes is logged", async () => {
  const a = await newAuth();
  const address = mailbox();
  const secrets: string[] = [];
  const run1 = async (g: GoogleConnectResult | Error, code: string, reconnectId?: string) => {
    stub.next = g;
    const state = await linked(a, reconnectId);
    secrets.push(code, state, state.split(".")[0], state.split(".")[1]);
    return completeLink(a, code, state);
  };
  const ok = await run1(grant(address), "code-secret-1");
  assert.ok("connectionId" in ok);
  await run1(grant(address), "code-secret-2"); // already_connected
  await run1(new Error("exchange failed for code-secret-3 token ya29.hidden refresh-hidden"), "code-secret-3");
  await run1(grant(mailbox(), { refreshToken: undefined }), "code-secret-4");
  const bad = "bad.state.value";
  secrets.push(bad);
  await completeLink(a, "code-secret-5", bad);
  secrets.push("code-secret-5", "access-", "refresh-", GMAIL_SCOPE, EMAIL_SCOPE, "ya29.hidden", "refresh-hidden", "gmail.modify", "userinfo.email");

  const text = JSON.stringify(logged);
  for (const secret of secrets) assert.ok(!text.includes(secret), `the log contains ${secret.slice(0, 20)}`);
  // The exchange failure is logged by class name and code only.
  assert.match(text, /errorName/);
});

// ---------- routes ----------

// Hina's way of mounting: the host's parser, identity from a header (stands in for ctx.auth.getAuth) and the problem handler.
const routes = async () => {
  const authenticated: RequestHandler = async (req, _res, next) => {
    const id = req.header("x-account");
    const row = id ? await prisma.account.findUnique({ where: { id } }) : null;
    if (!row) return next({ hinaProblem: true, status: 401, code: "unauthenticated", detail: "Sign in." });
    (req as AuthRequest).user = { id: row.id, workspaceId: row.workspaceId, email: null, displayName: null, plan: "free" };
    next();
  };
  const app = express();
  app.use(express.json());
  app.use(createShioriRouter({ authenticated }));
  app.use(errorHandler);
  const server = http.createServer(app);
  servers.push(server);
  const base = await listen(server);
  return async (method: string, path: string, who: AuthInfo | null, body?: unknown, raw?: string) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(who ? { "x-account": who.userId } : {}), ...(body !== undefined || raw !== undefined ? { "content-type": "application/json" } : {}) },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : undefined, cache: res.headers.get("cache-control") };
  };
};

const GENERIC = (code: string) => ({ message: "Could not connect that mailbox", code });

test("routes: link and complete answer 200 / 404 / 400 with the contract's bodies", async () => {
  const call = await routes();
  const a = await newAuth();
  const b = await newAuth();

  // Identity comes from the host: no identity, no answer.
  assert.equal((await call("POST", "/api/connections/google/link", null, {})).status, 401);
  assert.equal((await call("POST", "/api/connections/google/complete", null, { code: "c", state: "s" })).status, 401);

  const link = await call("POST", "/api/connections/google/link", a, {});
  assert.equal(link.status, 200);
  assert.deepEqual(Object.keys(link.json), ["url"]);
  assert.equal(link.cache, "no-store");
  const state = stateOf(link.json.url);
  assert.equal(claimsOf(state).uid, a.userId);
  // A body-less link works too.
  assert.equal((await call("POST", "/api/connections/google/link", a)).status, 200);

  // Reconnect: not owned, missing, malformed or the wrong type are all the same 404.
  const theirs = await makeConnection(b.userId, mailbox());
  for (const reconnectId of [theirs.id, randomUUID(), "nope", 5, null, "", {}, [theirs.id]]) {
    const r = await call("POST", "/api/connections/google/link", a, { reconnectId });
    assert.deepEqual([r.status, r.json], [404, { message: "Not found" }], JSON.stringify(reconnectId));
  }
  const own = await call("POST", "/api/connections/google/link", b, { reconnectId: theirs.id });
  assert.equal(own.status, 200);
  assert.equal(claimsOf(stateOf(own.json.url)).rid, theirs.id);

  // complete
  const address = mailbox();
  stub.next = grant(address);
  const bad = await call("POST", "/api/connections/google/complete", b, { code: "the-code", state });
  assert.deepEqual([bad.status, bad.json], [400, GENERIC("state")], "another user's state");
  assert.deepEqual(stub.calls, []);
  assert.ok(!bad.text.includes(state));
  const done = await call("POST", "/api/connections/google/complete", a, { code: "the-code", state });
  assert.equal(done.status, 200);
  assert.deepEqual(Object.keys(done.json), ["connectionId"]);
  assert.equal(done.cache, "no-store");
  assert.equal((await connectionRepo.findOwned(a.userId, done.json.connectionId))?.address, address.toLowerCase());

  // Same body fields: wrong types and caps are the same generic answer, never an exchange.
  stub.calls = [];
  const fresh = await linked(a);
  const long = "a".repeat(2049);
  const cases: [unknown, number | string, string][] = [
    [{ state: fresh }, 400, "google_failed"],
    [{ code: 7, state: fresh }, 400, "google_failed"],
    [{ code: long, state: fresh }, 400, "google_failed"],
    [{ code: "c" }, 400, "state"],
    [{ code: "c", state: 7 }, 400, "state"],
    [{ code: "c", state: long }, 400, "state"],
    [{ code: "c", state: [fresh] }, 400, "state"],
    [{}, 400, "state"],
  ];
  for (const [body, status, code] of cases) {
    const r = await call("POST", "/api/connections/google/complete", a, body);
    assert.deepEqual([r.status, r.json], [status, GENERIC(code)], JSON.stringify(body).slice(0, 60));
  }
  assert.deepEqual(stub.calls, []);

  // A ConnectError from the shared checks keeps the same body shape.
  stub.next = grant(address);
  const dupe = await call("POST", "/api/connections/google/complete", a, { code: "c", state: fresh });
  assert.deepEqual([dupe.status, dupe.json], [400, GENERIC("already_connected")]);
});
