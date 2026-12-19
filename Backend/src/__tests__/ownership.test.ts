import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { prisma } from "../db/prisma";
import { config } from "../config";
import { createApp } from "../app";
import * as connectionRepo from "../repositories/connectionRepo";
import { decrypt } from "../utils/crypto";
import { setMailTransport } from "../services/mailer";
import { registerWithPassword, verifyEmail } from "../services/authService";
import {
  GMAIL_SCOPE,
  EMAIL_SCOPE,
  setGoogleConnectClient,
  setOnConnectionRemoved,
  setConnectClock,
  CONNECT_STATE_TTL_MS,
  type GoogleConnectClient,
  type GoogleConnectResult,
} from "../services/connectionService";

// Runs against the dev database; every row is reachable from an account created here, and deleting
// those accounts cascades to identities and connections. Google is stubbed, mail goes to memory.
const run = `o${Date.now()}`;
const PASSWORD = "correct horse battery";
const servers: Server[] = [];
const originalConnectRedirect = config.googleConnectRedirectUri;
config.googleConnectRedirectUri = "http://localhost:3000/api/connections/google/callback";

let lastMailToken = "";
beforeEach(() => {
  setMailTransport(async (_to, _subject, text) => {
    lastMailToken = text.match(/token=([0-9a-f]+)/)?.[1] ?? "";
  });
  stub.calls = [];
  stub.revoked = [];
  stub.revokeFails = false;
  removed = [];
});

after(async () => {
  config.googleConnectRedirectUri = originalConnectRedirect;
  setMailTransport(null);
  setGoogleConnectClient(null);
  setOnConnectionRemoved(null);
  setConnectClock(null);
  for (const s of servers) s.close();
  await prisma.account.deleteMany({ where: { identities: { some: { subject: { startsWith: run } } } } });
  await prisma.$disconnect();
});

// ---- Google stub: tests set `next` to what the exchange should return ----
const stub = {
  calls: [] as string[],
  revoked: [] as string[],
  revokeFails: false,
  next: null as GoogleConnectResult | Error | null,
};
const client: GoogleConnectClient = {
  async exchangeCode(code) {
    stub.calls.push(code);
    if (stub.next instanceof Error) throw stub.next;
    return stub.next!;
  },
  async revoke(token) {
    stub.revoked.push(token);
    if (stub.revokeFails) throw new Error("revoke failed: secret-looking-token");
  },
};
setGoogleConnectClient(client);
let removed: string[] = [];
setOnConnectionRemoved((id) => {
  removed.push(id);
});

const grant = (email: string, over: Partial<GoogleConnectResult> = {}): GoogleConnectResult => ({
  accessToken: `access-${email}`,
  refreshToken: `refresh-${email}`,
  grantedScopes: [GMAIL_SCOPE, EMAIL_SCOPE],
  email,
  emailVerified: true,
  ...over,
});

// ---- HTTP helper with a cookie jar (same shape as auth.test.ts) ----
let base = "";
const ready = (async () => {
  const { app } = createApp({ legacyRoutes: false, rateLimit: false });
  const server = app.listen(0);
  servers.push(server);
  await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
})();

class Client {
  cookie = "";
  async call(method: string, path: string, body?: unknown) {
    await ready;
    const res = await fetch(base + path, {
      method,
      redirect: "manual",
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const [name, value] = pair.split("=");
      this.cookie = /expires=thu, 01 jan 1970/i.test(sc) || value === "" ? "" : `${name}=${value}`;
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not json */
    }
    return { status: res.status, json, text, location: res.headers.get("location") ?? "" };
  }
  get = (p: string) => this.call("GET", p);
  post = (p: string, b: unknown = {}) => this.call("POST", p, b);
  del = (p: string) => this.call("DELETE", p);
}

let counter = 0;
const uniqueEmail = (tag: string) => `${run}-${tag}${counter++}@test.local`;

// A signed-in client plus its account id.
const signedIn = async (tag: string) => {
  const email = uniqueEmail(tag);
  await registerWithPassword({ email, password: PASSWORD });
  assert.equal(await verifyEmail(lastMailToken), true);
  const c = new Client();
  const login = await c.post("/api/auth/login", { email, password: PASSWORD });
  assert.equal(login.status, 200);
  return { c, accountId: login.json.user.id as string };
};

const settings = (q: string) => `${config.frontendUrl}/settings?${q}`;

// Runs the real /start, then the callback with whichever state the test wants (default: the issued one).
const connect = async (c: Client, grantResult: GoogleConnectResult | Error, opts: { state?: string | null } = {}) => {
  const start = await c.get("/api/connections/google/start");
  assert.equal(start.status, 302);
  const issued = new URL(start.location).searchParams.get("state")!;
  stub.next = grantResult;
  const state = opts.state === undefined ? issued : opts.state;
  const qs = new URLSearchParams({ code: "the-code", ...(state === null ? {} : { state }) });
  return c.get(`/api/connections/google/callback?${qs}`);
};

const connectionIdFrom = (location: string) => new URL(location).searchParams.get("connected")!;

// ---------- auth ----------

test("every connection route needs a session", async () => {
  const c = new Client();
  for (const [m, p] of [
    ["GET", "/api/connections"],
    ["GET", "/api/connections/google/start"],
    ["GET", "/api/connections/google/callback?code=a&state=b"],
    ["POST", "/api/connections/x/reconnect"],
    ["DELETE", "/api/connections/x"],
  ]) {
    const r = await c.call(m, p, m === "POST" ? {} : undefined);
    assert.equal(r.status, 401, `${m} ${p}`);
  }
  assert.deepEqual(stub.calls, []);
});

// ---------- start ----------

test("start: redirects to Google with mail scopes, offline access, consent and the connect redirect", async () => {
  const { c } = await signedIn("start");
  const r = await c.get("/api/connections/google/start");
  assert.equal(r.status, 302);
  const u = new URL(r.location);
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("prompt"), "consent");
  assert.equal(u.searchParams.get("include_granted_scopes"), "false");
  assert.deepEqual(u.searchParams.get("scope")!.split(" ").sort(), [EMAIL_SCOPE, GMAIL_SCOPE].sort());
  assert.equal(u.searchParams.get("redirect_uri"), config.googleConnectRedirectUri);
  assert.match(u.searchParams.get("state")!, /^[0-9a-f]{48}$/);
});

// ---------- callback: state ----------

test("callback: missing or wrong state is refused and nothing is exchanged", async () => {
  const { c } = await signedIn("state");
  const missing = await connect(c, grant("a@x.test"), { state: null });
  assert.equal(missing.location, settings("error=state"));

  const wrong = await connect(c, grant("a@x.test"), { state: "0".repeat(48) });
  assert.equal(wrong.location, settings("error=state"));

  const short = await connect(c, grant("a@x.test"), { state: "abc" });
  assert.equal(short.location, settings("error=state"));

  // A callback with no /start at all.
  const { c: c2 } = await signedIn("nostart");
  stub.next = grant("a@x.test");
  const cold = await c2.get("/api/connections/google/callback?code=the-code&state=" + "0".repeat(48));
  assert.equal(cold.location, settings("error=state"));

  assert.deepEqual(stub.calls, [], "the Google exchange was never called");
});

test("callback: the state works once; a replay is refused", async () => {
  const { c } = await signedIn("replay");
  const start = await c.get("/api/connections/google/start");
  const state = new URL(start.location).searchParams.get("state")!;
  stub.next = grant(uniqueEmail("replay-mb"));
  const first = await c.get(`/api/connections/google/callback?code=c1&state=${state}`);
  assert.match(first.location, /connected=/);
  const second = await c.get(`/api/connections/google/callback?code=c2&state=${state}`);
  assert.equal(second.location, settings("error=state"));
  assert.deepEqual(stub.calls, ["c1"]);
});

test("callback: a wrong state burns the pending state too", async () => {
  const { c } = await signedIn("burn");
  const start = await c.get("/api/connections/google/start");
  const state = new URL(start.location).searchParams.get("state")!;
  stub.next = grant(uniqueEmail("burn-mb"));
  await c.get("/api/connections/google/callback?code=c1&state=" + "1".repeat(48));
  const good = await c.get(`/api/connections/google/callback?code=c2&state=${state}`);
  assert.equal(good.location, settings("error=state"));
  assert.deepEqual(stub.calls, []);
});

// ---------- callback: connect ----------

test("connect: creates the connection with a lowercased address and encrypted tokens", async () => {
  const { c, accountId } = await signedIn("create");
  const mailbox = uniqueEmail("Mixed").toUpperCase().replace("@TEST.LOCAL", "@Test.Local");
  const r = await connect(c, grant(mailbox));
  const id = connectionIdFrom(r.location);
  assert.equal(r.location, settings(`connected=${id}`));

  const row = await connectionRepo.findOwned(accountId, id);
  assert.ok(row);
  assert.equal(row!.address, mailbox.toLowerCase());
  assert.equal(row!.providerAccountId, mailbox.toLowerCase());
  assert.equal(row!.provider, "gmail");
  assert.equal(row!.status, "active");
  assert.notEqual(row!.accessToken, `access-${mailbox}`);
  assert.notEqual(row!.refreshToken, `refresh-${mailbox}`);
  assert.equal(decrypt(row!.accessToken), `access-${mailbox}`);
  assert.equal(decrypt(row!.refreshToken), `refresh-${mailbox}`);
});

test("connect: refusals leave nothing behind", async () => {
  const { c, accountId } = await signedIn("refuse");
  const mb = uniqueEmail("refuse-mb");

  const noRefresh = await connect(c, grant(mb, { refreshToken: undefined }));
  assert.equal(noRefresh.location, settings("error=no_refresh_token"));

  const unverified = await connect(c, grant(mb, { emailVerified: false }));
  assert.equal(unverified.location, settings("error=email_unverified"));

  const noScope = await connect(c, grant(mb, { grantedScopes: [EMAIL_SCOPE] }));
  assert.equal(noScope.location, settings("error=missing_scope"));

  const broken = await connect(c, new Error("boom with code the-code"));
  assert.equal(broken.location, settings("error=google_failed"));

  assert.deepEqual(await connectionRepo.listByAccount(accountId), []);
});

test("connect: the same address twice on one account is already_connected, case-insensitively", async () => {
  const { c, accountId } = await signedIn("dupe");
  const mb = uniqueEmail("dupe-mb");
  const first = await connect(c, grant(mb));
  const id = connectionIdFrom(first.location);
  const before = await connectionRepo.findOwned(accountId, id);

  const again = await connect(c, grant(mb.toUpperCase(), { accessToken: "other", refreshToken: "other" }));
  assert.equal(again.location, settings("error=already_connected"));
  assert.equal((await connectionRepo.listByAccount(accountId)).length, 1);
  const after = await connectionRepo.findOwned(accountId, id);
  assert.equal(after!.accessToken, before!.accessToken);
  assert.equal(after!.refreshToken, before!.refreshToken);
});

test("connect: a mailbox owned by another account is refused and the owner's tokens stay byte-for-byte", async () => {
  const a = await signedIn("owner");
  const b = await signedIn("thief");
  const mb = uniqueEmail("shared-mb");
  const id = connectionIdFrom((await connect(a.c, grant(mb))).location);
  const before = await connectionRepo.findOwned(a.accountId, id);

  const r = await connect(b.c, grant(mb, { accessToken: "b-access", refreshToken: "b-refresh" }));
  assert.equal(r.location, settings("error=already_connected"));

  const after = await connectionRepo.findOwned(a.accountId, id);
  assert.deepEqual(after, before, "the first connection is untouched");
  assert.deepEqual(await connectionRepo.listByAccount(b.accountId), []);
});

// ---------- list ----------

test("list: only the caller's connections, with schedule shape and no tokens", async () => {
  const a = await signedIn("list-a");
  const b = await signedIn("list-b");
  const idA = connectionIdFrom((await connect(a.c, grant(uniqueEmail("la-mb")))).location);
  const idB = connectionIdFrom((await connect(b.c, grant(uniqueEmail("lb-mb")))).location);

  const la = await a.c.get("/api/connections");
  assert.equal(la.status, 200);
  assert.equal(la.json.length, 1);
  const item = la.json[0];
  assert.equal(item.id, idA);
  assert.equal(item.provider, "gmail");
  assert.equal(item.status, "active");
  assert.equal(item.isRunning, false);
  assert.equal(item.lastProcessedAt, null);
  assert.deepEqual(Object.keys(item.schedule).sort(), [
    "dailyInterval", "dailyTime", "enabled", "intervalMinutes", "isRunning", "lastManualRunAt",
    "lastProcessedAt", "lastProcessedCount", "lastScheduledRunAt", "runningType", "type",
  ]);
  assert.ok(!/accessToken|refreshToken|providerAccountId/i.test(la.text));
  assert.ok(!la.text.includes(idB));

  const lb = await b.c.get("/api/connections");
  assert.deepEqual(lb.json.map((x: any) => x.id), [idB]);
});

// ---------- ownership ----------

test("ownership: account B gets the same 404 for A's id, a nonexistent id and a malformed id", async () => {
  const a = await signedIn("own-a");
  const b = await signedIn("own-b");
  const idA = connectionIdFrom((await connect(a.c, grant(uniqueEmail("own-mb")))).location);
  const ghost = "11111111-2222-4333-8444-555555555555";

  const statesBefore = await prisma.connection.findUnique({ where: { id: idA } });
  for (const [method, path] of [
    ["DELETE", (id: string) => `/api/connections/${id}`],
    ["POST", (id: string) => `/api/connections/${id}/reconnect`],
  ] as const) {
    const bodies: string[] = [];
    for (const id of [idA, ghost, "x", "not-a-uuid%20--", "a%2Fb"]) {
      const r = await b.c.call(method, (path as (id: string) => string)(id), method === "POST" ? {} : undefined);
      assert.equal(r.status, 404, `${method} ${id}`);
      bodies.push(r.text);
    }
    assert.ok(bodies.every((t) => t === bodies[0]), `${method}: identical bodies ${JSON.stringify(bodies)}`);
    assert.deepEqual(JSON.parse(bodies[0]), { message: "Not found" });
  }
  assert.deepEqual(await prisma.connection.findUnique({ where: { id: idA } }), statesBefore, "A's connection is untouched");
  assert.deepEqual(removed, []);
  assert.deepEqual(stub.revoked, []);
});

// ---------- reconnect ----------

test("reconnect: returns a start URL; the callback replaces tokens and flips needs_reconnect to active", async () => {
  const { c, accountId } = await signedIn("recon");
  const mb = uniqueEmail("recon-mb");
  const id = connectionIdFrom((await connect(c, grant(mb))).location);
  await connectionRepo.markNeedsReconnect(id);
  assert.equal((await connectionRepo.findOwned(accountId, id))!.status, "needs_reconnect");
  const old = await connectionRepo.findOwned(accountId, id);

  const r = await c.post(`/api/connections/${id}/reconnect`);
  assert.equal(r.status, 200);
  const u = new URL(r.json.url);
  assert.equal(u.searchParams.get("prompt"), "consent");
  assert.equal(u.searchParams.get("access_type"), "offline");
  const state = u.searchParams.get("state")!;

  stub.next = grant(mb.toUpperCase(), { accessToken: "new-access", refreshToken: "new-refresh" });
  const cb = await c.get(`/api/connections/google/callback?code=c1&state=${state}`);
  assert.equal(cb.location, settings(`connected=${id}`));

  const row = await connectionRepo.findOwned(accountId, id);
  assert.equal(row!.status, "active");
  assert.notEqual(row!.accessToken, old!.accessToken);
  assert.equal(decrypt(row!.accessToken), "new-access");
  assert.equal(decrypt(row!.refreshToken), "new-refresh");
  assert.equal((await connectionRepo.listByAccount(accountId)).length, 1, "no second connection");
});

test("reconnect: a different Google address is refused and nothing changes", async () => {
  const { c, accountId } = await signedIn("recon-mm");
  const mb = uniqueEmail("recon-mm-mb");
  const id = connectionIdFrom((await connect(c, grant(mb))).location);
  await connectionRepo.markNeedsReconnect(id);
  const before = await connectionRepo.findOwned(accountId, id);

  const { json } = await c.post(`/api/connections/${id}/reconnect`);
  const state = new URL(json.url).searchParams.get("state")!;
  stub.next = grant(uniqueEmail("someone-else"));
  const cb = await c.get(`/api/connections/google/callback?code=c1&state=${state}`);
  assert.equal(cb.location, settings("error=address_mismatch"));
  assert.deepEqual(await connectionRepo.findOwned(accountId, id), before);
  assert.equal((await connectionRepo.listByAccount(accountId)).length, 1);
});

test("reconnect: a state issued for a plain connect cannot be used to take over another's reconnect", async () => {
  // The reconnect target lives in the server-side session, never in the callback URL.
  const { c, accountId } = await signedIn("recon-url");
  const mb = uniqueEmail("recon-url-mb");
  const id = connectionIdFrom((await connect(c, grant(mb))).location);
  const start = await c.get("/api/connections/google/start");
  const state = new URL(start.location).searchParams.get("state")!;
  stub.next = grant(mb, { accessToken: "x", refreshToken: "y" });
  const cb = await c.get(`/api/connections/google/callback?code=c1&state=${state}&reconnectId=${id}&connectionId=${id}`);
  assert.equal(cb.location, settings("error=already_connected"));
  assert.equal(decrypt((await connectionRepo.findOwned(accountId, id))!.refreshToken), `refresh-${mb}`);
});

// ---------- delete ----------

test("delete: revokes at Google, removes the connection and its messages, calls the hook, 204", async () => {
  const { c, accountId } = await signedIn("del");
  const mb = uniqueEmail("del-mb");
  const id = connectionIdFrom((await connect(c, grant(mb))).location);
  const row = (await connectionRepo.findOwned(accountId, id))!;
  await prisma.processedMessage.create({
    data: { workspaceId: row.workspaceId, connectionId: id, externalId: `${run}-m1`, subject: "hi" },
  });

  const r = await c.del(`/api/connections/${id}`);
  assert.equal(r.status, 204);
  assert.equal(r.text, "");
  assert.deepEqual(stub.revoked, [`refresh-${mb}`]);
  assert.deepEqual(removed, [id]);
  assert.equal(await connectionRepo.findOwned(accountId, id), null);
  assert.equal(await prisma.processedMessage.count({ where: { connectionId: id } }), 0, "messages cascaded");

  const again = await c.del(`/api/connections/${id}`);
  assert.equal(again.status, 404);
  assert.deepEqual(removed, [id], "hook not called twice");
});

test("delete: a failing revoke is ignored and logs no token", async () => {
  const { c, accountId } = await signedIn("del-fail");
  const mb = uniqueEmail("del-fail-mb");
  const id = connectionIdFrom((await connect(c, grant(mb))).location);
  stub.revokeFails = true;

  const logged: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
  try {
    const r = await c.del(`/api/connections/${id}`);
    assert.equal(r.status, 204);
  } finally {
    console.error = orig;
  }
  assert.equal(await connectionRepo.findOwned(accountId, id), null);
  assert.deepEqual(removed, [id]);
  const all = logged.join("\n");
  assert.ok(!all.includes(`refresh-${mb}`) && !all.includes("secret-looking-token"), "no token in the log");
});

test("delete: a throwing onRemoved hook does not fail the request", async () => {
  const { c, accountId } = await signedIn("del-hook");
  const id = connectionIdFrom((await connect(c, grant(uniqueEmail("del-hook-mb")))).location);
  setOnConnectionRemoved(() => {
    throw new Error("hook down");
  });
  const orig = console.error;
  console.error = () => {};
  try {
    const r = await c.del(`/api/connections/${id}`);
    assert.equal(r.status, 204);
  } finally {
    console.error = orig;
    setOnConnectionRemoved((cid) => {
      removed.push(cid);
    });
  }
  assert.equal(await connectionRepo.findOwned(accountId, id), null);
});


// ---------- hardening ----------

test("callback: a multibyte state of the right string length is a state error, not a crash", async () => {
  const { c } = await signedIn("multibyte");
  const r = await connect(c, grant("a@x.test"), { state: "é".repeat(48) });
  assert.equal(r.location, settings("error=state"));
  assert.deepEqual(stub.calls, []);
});

test("callback: a state older than ten minutes is refused; just inside the window is accepted", async () => {
  const { c } = await signedIn("ttl");
  const t0 = Date.now();
  try {
    setConnectClock(() => t0);
    const start = await c.get("/api/connections/google/start");
    const state = new URL(start.location).searchParams.get("state")!;
    setConnectClock(() => t0 + CONNECT_STATE_TTL_MS + 1);
    stub.next = grant(uniqueEmail("ttl-mb"));
    const late = await c.get(`/api/connections/google/callback?code=c1&state=${state}`);
    assert.equal(late.location, settings("error=state"));
    assert.deepEqual(stub.calls, []);

    setConnectClock(() => t0);
    const start2 = await c.get("/api/connections/google/start");
    const state2 = new URL(start2.location).searchParams.get("state")!;
    setConnectClock(() => t0 + CONNECT_STATE_TTL_MS - 1000);
    const ok = await c.get(`/api/connections/google/callback?code=c2&state=${state2}`);
    assert.match(ok.location, /connected=/);
  } finally {
    setConnectClock(null);
  }
});

test("callback: another session's valid state is refused even when this session has its own pending state", async () => {
  const a = await signedIn("xs-a");
  const b = await signedIn("xs-b");
  const startA = await a.c.get("/api/connections/google/start");
  const stateA = new URL(startA.location).searchParams.get("state")!;
  const startB = await b.c.get("/api/connections/google/start");
  const stateB = new URL(startB.location).searchParams.get("state")!;
  stub.next = grant(uniqueEmail("xs-mb"));

  const r = await b.c.get(`/api/connections/google/callback?code=c1&state=${stateA}`);
  assert.equal(r.location, settings("error=state"));
  assert.deepEqual(stub.calls, []);
  assert.deepEqual(await connectionRepo.listByAccount(b.accountId), []);
  // B's own pending state was burned by the failed attempt.
  const retry = await b.c.get(`/api/connections/google/callback?code=c2&state=${stateB}`);
  assert.equal(retry.location, settings("error=state"));
  // A's state still works for A.
  const okA = await a.c.get(`/api/connections/google/callback?code=c3&state=${stateA}`);
  assert.match(okA.location, /connected=/);
});

test("callback: no code (consent denied) -> google_failed and the state is burned", async () => {
  const { c } = await signedIn("denied");
  const start = await c.get("/api/connections/google/start");
  const state = new URL(start.location).searchParams.get("state")!;
  const denied = await c.get(`/api/connections/google/callback?error=access_denied&state=${state}`);
  assert.equal(denied.location, settings("error=google_failed"));
  stub.next = grant(uniqueEmail("denied-mb"));
  const retry = await c.get(`/api/connections/google/callback?code=c1&state=${state}`);
  assert.equal(retry.location, settings("error=state"));
  assert.deepEqual(stub.calls, []);
});

test("reconnect: the connection deleted mid-flow -> not_found and no connection appears", async () => {
  const { c, accountId } = await signedIn("recon-gone");
  const mb = uniqueEmail("recon-gone-mb");
  const id = connectionIdFrom((await connect(c, grant(mb))).location);
  const { json } = await c.post(`/api/connections/${id}/reconnect`);
  const state = new URL(json.url).searchParams.get("state")!;
  assert.equal((await c.del(`/api/connections/${id}`)).status, 204);

  stub.next = grant(mb);
  const cb = await c.get(`/api/connections/google/callback?code=c1&state=${state}`);
  assert.equal(cb.location, settings("error=not_found"));
  assert.deepEqual(await connectionRepo.listByAccount(accountId), []);
});

test("a rejected fresh grant is revoked at Google (already_connected, address_mismatch, email_unverified)", async () => {
  const a = await signedIn("rv-a");
  const b = await signedIn("rv-b");
  const mb = uniqueEmail("rv-mb");
  const id = connectionIdFrom((await connect(a.c, grant(mb))).location);

  // already_connected: the NEW refresh token is revoked, not the stored one; a failing revoke changes nothing.
  stub.revokeFails = true;
  const dupe = await connect(b.c, grant(mb, { refreshToken: "dupe-refresh" }));
  assert.equal(dupe.location, settings("error=already_connected"));
  assert.deepEqual(stub.revoked, ["dupe-refresh"]);
  stub.revokeFails = false;
  assert.equal(decrypt((await connectionRepo.findOwned(a.accountId, id))!.refreshToken), `refresh-${mb}`);

  // address_mismatch
  const { json } = await a.c.post(`/api/connections/${id}/reconnect`);
  const state = new URL(json.url).searchParams.get("state")!;
  stub.next = grant(uniqueEmail("rv-other"), { refreshToken: "mismatch-refresh" });
  const mm = await a.c.get(`/api/connections/google/callback?code=c1&state=${state}`);
  assert.equal(mm.location, settings("error=address_mismatch"));
  assert.deepEqual(stub.revoked, ["dupe-refresh", "mismatch-refresh"]);

  // email_unverified
  const un = await connect(b.c, grant(uniqueEmail("rv-un"), { refreshToken: "unverified-refresh", emailVerified: false }));
  assert.equal(un.location, settings("error=email_unverified"));
  assert.deepEqual(stub.revoked, ["dupe-refresh", "mismatch-refresh", "unverified-refresh"]);

  // a successful connect revokes nothing
  const before = stub.revoked.length;
  await connect(b.c, grant(uniqueEmail("rv-ok")));
  assert.equal(stub.revoked.length, before);
});
