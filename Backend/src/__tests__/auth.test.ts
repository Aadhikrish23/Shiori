import { test, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { prisma } from "../db/prisma";
import { config } from "../config";
import * as identityRepo from "../repositories/identityRepo";
import * as accountRepo from "../repositories/accountRepo";
import { createApp } from "../app";
import * as passwordModule from "../services/passwordService";
import { hashPassword, verifyPassword } from "../services/passwordService";
import { sendMail, setMailTransport } from "../services/mailer";
import {
  AuthError,
  loginWithGoogle,
  loginWithPassword,
  registerWithPassword,
  setGoogleLoginClient,
  verifyEmail,
} from "../services/authService";

// Runs against the dev database but only touches rows whose subject starts with `run`;
// deleting the accounts cascades to identities and tokens. No call leaves the machine:
// mail goes to an in-memory outbox and the Google token exchange is stubbed.
const run = `t${Date.now()}`;
const PASSWORD = "correct horse battery";
const servers: Server[] = [];
const originalLoginRedirect = config.googleLoginRedirectUri;

type Mail = { to: string; subject: string; text: string };
let outbox: Mail[] = [];
beforeEach(() => {
  outbox = [];
  setMailTransport(async (to, subject, text) => {
    outbox.push({ to, subject, text });
  });
});

const lastToken = () => {
  const m = outbox[outbox.length - 1]?.text.match(/token=([0-9a-f]+)/);
  assert.ok(m, "a verification link was mailed");
  return m![1];
};

after(async () => {
  config.googleLoginRedirectUri = originalLoginRedirect;
  setMailTransport(null);
  setGoogleLoginClient(null);
  for (const s of servers) s.close();
  await prisma.account.deleteMany({
    where: { identities: { some: { subject: { startsWith: run } } } },
  });
  await prisma.$disconnect();
});

// A tiny fetch wrapper with a manual cookie jar.
const startApp = async (opts: Parameters<typeof createApp>[0] = {}) => {
  const { app } = createApp({ legacyRoutes: false, rateLimit: false, ...opts });
  const server = app.listen(0);
  servers.push(server);
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  class Client {
    cookie = "";
    lastSetCookie: string[] = [];
    async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
      const res = await fetch(base + path, {
        method,
        redirect: "manual",
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(this.cookie ? { cookie: this.cookie } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      this.lastSetCookie = res.headers.getSetCookie();
      for (const sc of this.lastSetCookie) {
        const [pair] = sc.split(";");
        const [name, value] = pair.split("=");
        if (/expires=thu, 01 jan 1970/i.test(sc) || value === "") this.cookie = "";
        else this.cookie = `${name}=${value}`;
      }
      const text = await res.text();
      let json: any = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        /* not json */
      }
      return { status: res.status, json, res, text };
    }
    post = (p: string, b?: unknown) => this.call("POST", p, b ?? {});
    get = (p: string) => this.call("GET", p);
  }
  return { base, client: () => new Client() };
};

let counter = 0;
const uniqueEmail = (tag: string) => `${run}-${tag}${counter++}@test.local`;

const registerAndVerify = async (email: string) => {
  await registerWithPassword({ email, password: PASSWORD, displayName: "Tester" });
  assert.equal(await verifyEmail(lastToken()), true);
};

// ---------- password hashing ----------

test("password: scrypt format, round trip, tampered hash rejected", async () => {
  const stored = await hashPassword("a long enough password");
  const parts = stored.split("$");
  assert.equal(parts.length, 6);
  assert.equal(parts[0], "scrypt");
  assert.ok(Number(parts[1]) >= 16384 && Number(parts[2]) >= 8 && Number(parts[3]) >= 1);
  assert.equal(Buffer.from(parts[4], "base64").length, 16);
  assert.notEqual(stored, await hashPassword("a long enough password"), "salt is random");

  assert.equal(await verifyPassword("a long enough password", stored), true);
  assert.equal(await verifyPassword("a long enough passworD", stored), false);

  const flipped = Buffer.from(parts[5], "base64");
  flipped[0] ^= 0xff;
  const tampered = [...parts.slice(0, 5), flipped.toString("base64")].join("$");
  assert.equal(await verifyPassword("a long enough password", tampered), false);

  for (const junk of ["", "plain", "scrypt$x$y$z$a$b", "bcrypt$1$2$3$4$5", "scrypt$16384$8$1$AA$"]) {
    assert.equal(await verifyPassword("a long enough password", junk), false);
  }
});

// ---------- services ----------

test("register: weak password is rejected without mail; new and existing email resolve the same way", async () => {
  await assert.rejects(
    registerWithPassword({ email: uniqueEmail("short"), password: "123456789" }),
    (e: any) => e instanceof AuthError && e.code === "weak",
  );
  assert.equal(outbox.length, 0);

  const email = uniqueEmail("same-outcome");
  assert.equal(await registerWithPassword({ email, password: PASSWORD }), undefined);
  assert.equal(await registerWithPassword({ email, password: PASSWORD }), undefined);
  const verifiedEmail = uniqueEmail("same-outcome-v");
  await registerAndVerify(verifiedEmail);
  assert.equal(await registerWithPassword({ email: verifiedEmail, password: PASSWORD }), undefined);
});

test("register then login before verify -> unverified; verify then login -> ok", async () => {
  const email = uniqueEmail("flow");
  await registerWithPassword({ email, password: PASSWORD, displayName: "Flow" });
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to, email);
  assert.match(outbox[0].text, /\/api\/auth\/verify\?token=[0-9a-f]+/);

  await assert.rejects(
    loginWithPassword(email, PASSWORD),
    (e: any) => e instanceof AuthError && e.code === "unverified",
  );
  assert.equal(await verifyEmail(lastToken()), true);
  const { account } = await loginWithPassword(email.toUpperCase(), PASSWORD);
  assert.equal(account.displayName, "Flow");
});

test("login: wrong password and unknown email are the same error and both run exactly one verify", async () => {
  const email = uniqueEmail("same");
  await registerAndVerify(email);

  const spy = mock.method(passwordModule, "verifyPassword");
  const attempt = async (e: string, p: string) => {
    spy.mock.resetCalls();
    let err: any;
    try {
      await loginWithPassword(e, p);
    } catch (x) {
      err = x;
    }
    return { err, calls: spy.mock.calls.map((c) => c.arguments) };
  };
  try {
    const wrong = await attempt(email, "definitely wrong");
    const unknown = await attempt(uniqueEmail("ghost"), "definitely wrong");
    const malformed = await attempt("not-an-email", "definitely wrong");

    for (const r of [wrong, unknown, malformed]) {
      assert.ok(r.err instanceof AuthError && r.err.code === "invalid");
      assert.equal(r.calls.length, 1, "a real scrypt verify ran");
      assert.match(String(r.calls[0][1]), /^scrypt\$\d+\$\d+\$\d+\$/, "against a well-formed hash");
    }
    assert.equal(wrong.err.message, unknown.err.message);
    assert.equal(wrong.err.message, malformed.err.message);
  } finally {
    spy.mock.restore();
  }
});

test("register: same email in another case does not create a second account", async () => {
  const email = uniqueEmail("dup");
  await registerWithPassword({ email, password: PASSWORD });
  await registerWithPassword({ email: `  ${email.toUpperCase()} `, password: "another password!" });
  const identities = await prisma.loginIdentity.findMany({ where: { subject: email.toLowerCase() } });
  assert.equal(identities.length, 1);
  assert.equal(await prisma.account.count({ where: { id: identities[0].accountId } }), 1);
});

test("register: existing unverified email gets a fresh link, verified one gets no mail", async () => {
  const email = uniqueEmail("resend");
  await registerWithPassword({ email, password: PASSWORD });
  const first = lastToken();
  await registerWithPassword({ email, password: PASSWORD });
  assert.equal(outbox.length, 2);
  const second = lastToken();
  assert.notEqual(first, second);

  assert.equal(await verifyEmail(second), true);
  outbox = [];
  await registerWithPassword({ email, password: PASSWORD });
  assert.equal(outbox.length, 0, "no mail for an already verified email");
});

test("verify: token reuse and expiry rejected, garbage rejected", async () => {
  const email = uniqueEmail("tok");
  await registerWithPassword({ email, password: PASSWORD });
  const token = lastToken();
  assert.equal(await verifyEmail(token), true);
  assert.equal(await verifyEmail(token), false, "reuse");
  assert.equal(await verifyEmail("not-a-token"), false);
  assert.equal(await verifyEmail(""), false);

  const email2 = uniqueEmail("exp");
  await registerWithPassword({ email: email2, password: PASSWORD });
  const expiring = lastToken();
  const ident = (await identityRepo.findPasswordByEmail(email2))!;
  await prisma.verificationToken.updateMany({
    where: { identityId: ident.id },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  assert.equal(await verifyEmail(expiring), false, "expired");
  const again = await identityRepo.findPasswordByEmail(email2);
  assert.equal(again!.emailVerifiedAt, null);
});

// ---------- Google login (stubbed exchange) ----------

const stubGoogle = (info: { sub: string; email: string; emailVerified: boolean; name?: string }) => {
  const calls: string[] = [];
  setGoogleLoginClient({
    async exchangeCode(code) {
      calls.push(code);
      return info;
    },
  });
  return calls;
};

test("google: email_verified false is rejected before any repo call", async () => {
  const sub = `${run}-gsub-unverified`;
  const email = `${sub}@test.local`;
  stubGoogle({ sub, email, emailVerified: false });
  await assert.rejects(
    loginWithGoogle("code"),
    (e: any) => e instanceof AuthError && e.code === "google_unverified",
  );
  assert.equal(await identityRepo.findByKindSubject("google", sub), null);

  // not just `false`: anything other than boolean true fails
  stubGoogle({ sub, email, emailVerified: "true" as any });
  await assert.rejects(loginWithGoogle("code"), (e: any) => e instanceof AuthError);
  assert.equal(await identityRepo.findByKindSubject("google", sub), null);
});

test("google: same sub twice gives one account", async () => {
  const sub = `${run}-gsub-twice`;
  stubGoogle({ sub, email: `${sub}@test.local`, emailVerified: true, name: "G Twice" });
  const a = await loginWithGoogle("c1");
  const b = await loginWithGoogle("c2");
  assert.equal(a.id, b.id);
  assert.equal(await prisma.loginIdentity.count({ where: { kind: "google", subject: sub } }), 1);
  assert.equal(a.displayName, "G Twice");
});

test("google: a migrated row keyed by lowercased email is adopted and re-keyed to the sub", async () => {
  const email = `${run}-migrated@test.local`;
  const account = await accountRepo.create({ displayName: `${run}-migrated` });
  await identityRepo.createGoogle(account.id, email, email); // migration stored the email as subject
  const sub = `${run}-gsub-migrated`;
  stubGoogle({ sub, email: email.toUpperCase().replace("@TEST.LOCAL", "@Test.Local"), emailVerified: true });
  const got = await loginWithGoogle("c");
  assert.equal(got.id, account.id);
  assert.equal(await identityRepo.findByKindSubject("google", email), null);
  assert.equal((await identityRepo.findByKindSubject("google", sub))!.accountId, account.id);
  assert.equal((await loginWithGoogle("c")).id, account.id);
});

test("google: never links to a password account with the same email", async () => {
  const email = uniqueEmail("nolink");
  await registerAndVerify(email);
  const passwordIdentity = (await identityRepo.findPasswordByEmail(email))!;
  const sub = `${run}-gsub-nolink`;
  stubGoogle({ sub, email, emailVerified: true });
  const g = await loginWithGoogle("c");
  assert.notEqual(g.id, passwordIdentity.accountId);
  const stillThere = await identityRepo.findPasswordByEmail(email);
  assert.equal(stillThere!.accountId, passwordIdentity.accountId);
});

// ---------- HTTP ----------

test("http: /auth/me is 401 {user:null} without a session", async () => {
  const { client } = await startApp();
  const r = await client().get("/api/auth/me");
  assert.equal(r.status, 401);
  assert.deepEqual(r.json, { user: null });
});

test("http: register validates, same 201 body for new and existing, never reveals existence", async () => {
  const { client } = await startApp();
  const c = client();
  const email = uniqueEmail("http-reg");

  const short = await c.post("/api/auth/register", { email, password: "short" });
  assert.equal(short.status, 400);
  assert.equal(typeof short.json.message, "string");

  const bad = await c.post("/api/auth/register", { email: "nope", password: PASSWORD });
  assert.equal(bad.status, 400);

  const first = await c.post("/api/auth/register", { email, password: PASSWORD });
  assert.equal(first.status, 201);
  assert.equal(outbox.length, 1);
  assert.ok(outbox[0].text.includes(`${config.backendUrl}/api/auth/verify?token=`));

  assert.equal((await c.get(`/api/auth/verify?token=${lastToken()}`)).status, 302);
  outbox = [];
  const second = await c.post("/api/auth/register", { email: email.toUpperCase(), password: PASSWORD });
  assert.equal(second.status, 201);
  assert.deepEqual(second.json, first.json);
  assert.equal(outbox.length, 0);
});

test("http: login 401 identical body, 403 unverified, session cookie flags, me, logout", async () => {
  const { client } = await startApp();
  const c = client();
  const email = uniqueEmail("http-login");
  await c.post("/api/auth/register", { email, password: PASSWORD, displayName: "Http" });

  const unverified = await c.post("/api/auth/login", { email, password: PASSWORD });
  assert.equal(unverified.status, 403);
  assert.equal(unverified.json.code, "unverified");

  const v = await c.get(`/api/auth/verify?token=${lastToken()}`);
  assert.equal(v.status, 302);
  assert.equal(v.res.headers.get("location"), `${config.frontendUrl}/auth/login?verified=1`);
  const bad = await c.get(`/api/auth/verify?token=${lastToken()}`);
  assert.equal(bad.res.headers.get("location"), `${config.frontendUrl}/auth/login?verified=0`);
  assert.equal((await c.get("/api/auth/verify")).res.headers.get("location"), `${config.frontendUrl}/auth/login?verified=0`);

  const wrong = await c.post("/api/auth/login", { email, password: "wrong password!!" });
  const ghost = await c.post("/api/auth/login", { email: uniqueEmail("ghost"), password: "wrong password!!" });
  assert.equal(wrong.status, 401);
  assert.equal(ghost.status, 401);
  assert.deepEqual(wrong.json, ghost.json);
  assert.equal(c.cookie, "", "no session on a failed login");

  const ok = await c.post("/api/auth/login", { email: email.toUpperCase(), password: PASSWORD });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.email, email);
  assert.equal(ok.json.user.displayName, "Http");
  assert.equal(ok.json.user.plan, "free");
  assert.ok(ok.json.user.id);
  assert.equal(Object.keys(ok.json.user).sort().join(), "displayName,email,id,plan");
  const sc = c.lastSetCookie.find((s) => s.startsWith("connect.sid="))!;
  assert.match(sc, /HttpOnly/i);
  assert.match(sc, /SameSite=Lax/i);
  assert.doesNotMatch(sc, /;\s*Secure/i, "not secure outside production");

  const me = await c.get("/api/auth/me");
  assert.equal(me.status, 200);
  assert.deepEqual(me.json, { user: ok.json.user });

  const out = await c.post("/api/auth/logout");
  assert.equal(out.status, 204);
  assert.ok(c.lastSetCookie.some((s) => /connect\.sid=;/.test(s) || /expires=thu, 01 jan 1970/i.test(s)));
  assert.equal((await c.get("/api/auth/me")).status, 401);
});

test("http: logout destroys the session on the server (old cookie stops working)", async () => {
  const { client } = await startApp();
  const c = client();
  const email = uniqueEmail("http-logout");
  await registerAndVerify(email);
  await c.post("/api/auth/login", { email, password: PASSWORD });
  const saved = c.cookie;
  assert.equal((await c.get("/api/auth/me")).status, 200);
  await c.post("/api/auth/logout");
  c.cookie = saved; // replay the old cookie
  assert.equal((await c.get("/api/auth/me")).status, 401);
});

test("http: session id is regenerated on login", async () => {
  const { client } = await startApp();
  const c = client();
  const email = uniqueEmail("http-regen");
  await registerAndVerify(email);
  await c.post("/api/auth/login", { email, password: PASSWORD });
  const first = c.cookie;
  await c.post("/api/auth/login", { email, password: PASSWORD });
  assert.notEqual(c.cookie, first);
  assert.ok(first);
});

test("http: a deleted account is logged out on the next request", async () => {
  const { client } = await startApp();
  const c = client();
  const email = uniqueEmail("http-deleted");
  await registerAndVerify(email);
  await c.post("/api/auth/login", { email, password: PASSWORD });
  assert.equal((await c.get("/api/auth/me")).status, 200);
  const ident = (await identityRepo.findPasswordByEmail(email))!;
  await prisma.account.delete({ where: { id: ident.accountId } });
  const r = await c.get("/api/auth/me");
  assert.equal(r.status, 401);
  assert.deepEqual(r.json, { user: null });
});

test("requireAuth: loads the user, sets workspaceId, destroys the session of a deleted account", async () => {
  const { requireAuth } = await import("../middlewares/auth.middleware");
  const email = uniqueEmail("mw");
  await registerAndVerify(email);
  const ident = (await identityRepo.findPasswordByEmail(email))!;
  const account = (await accountRepo.findById(ident.accountId))!;

  const call = async (session: any) => {
    const req: any = { session };
    const out: any = { status: 0, body: undefined as any, nexted: false };
    const res: any = {
      status(c: number) { out.status = c; return this; },
      json(b: any) { out.body = b; return this; },
    };
    await requireAuth(req, res, () => { out.nexted = true; });
    return { req, out };
  };

  let destroyed = false;
  const { req, out } = await call({ accountId: account.id, destroy: (cb: any) => { destroyed = true; cb?.(); } });
  assert.equal(out.nexted, true);
  assert.equal(req.user.id, account.id);
  assert.equal(req.user.email, email);
  assert.equal(req.user.plan, "free");
  assert.equal(req.user.workspaceId, account.workspaceId);
  assert.equal(destroyed, false);

  const none = await call({ destroy: (cb: any) => cb?.() });
  assert.equal(none.out.status, 401);
  const malformed = await call({ accountId: "not-a-uuid", destroy: (cb: any) => cb?.() });
  assert.equal(malformed.out.status, 401);

  await prisma.account.delete({ where: { id: account.id } });
  const gone = await call({ accountId: account.id, destroy: (cb: any) => { destroyed = true; cb?.(); } });
  assert.equal(gone.out.status, 401);
  assert.equal(gone.out.nexted, false);
  assert.equal(destroyed, true);
});

test("http: CORS allows only the configured frontend origin with credentials", async () => {
  const { base } = await startApp();
  const res = await fetch(`${base}/api/auth/me`, { headers: { origin: config.frontendUrl } });
  assert.equal(res.headers.get("access-control-allow-origin"), config.frontendUrl);
  assert.equal(res.headers.get("access-control-allow-credentials"), "true");
});

test("http: Google login redirect uses identity scopes and the login redirect uri only", async () => {
  config.googleLoginRedirectUri = "http://localhost:3000/api/auth/google/callback";
  const { client } = await startApp();
  const c = client();
  const r = await c.get("/api/auth/google");
  assert.equal(r.status, 302);
  const url = new URL(r.res.headers.get("location")!);
  assert.equal(url.host, "accounts.google.com");
  assert.equal(url.searchParams.get("scope"), "openid email profile");
  assert.equal(url.searchParams.get("redirect_uri"), config.googleLoginRedirectUri);
  assert.ok(url.searchParams.get("state"));
  assert.notEqual(url.searchParams.get("access_type"), "offline");
});

test("http: Google callback sets the session; bad state, unverified email and missing code are refused", async () => {
  config.googleLoginRedirectUri = "http://localhost:3000/api/auth/google/callback";
  const { client } = await startApp();
  const sub = `${run}-gsub-http`;
  const email = `${sub}@test.local`;

  const startFlow = async () => {
    const c = client();
    const r = await c.get("/api/auth/google");
    return { c, state: new URL(r.res.headers.get("location")!).searchParams.get("state")! };
  };

  // happy path
  stubGoogle({ sub, email, emailVerified: true, name: "Gee" });
  let { c, state } = await startFlow();
  const ok = await c.get(`/api/auth/google/callback?code=abc&state=${state}`);
  assert.equal(ok.status, 302);
  assert.equal(ok.res.headers.get("location"), `${config.frontendUrl}/dashboard`);
  const me = await c.get("/api/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.json.user.displayName, "Gee");

  // wrong state: the exchange is never attempted
  const calls = stubGoogle({ sub, email, emailVerified: true });
  ({ c } = await startFlow());
  const badState = await c.get("/api/auth/google/callback?code=abc&state=forged");
  assert.equal(badState.status, 302);
  assert.match(badState.res.headers.get("location")!, /\/auth\/login\?error=google/);
  assert.equal(calls.length, 0);
  assert.equal((await c.get("/api/auth/me")).status, 401);

  // no code
  ({ c, state } = await startFlow());
  const noCode = await c.get(`/api/auth/google/callback?state=${state}`);
  assert.match(noCode.res.headers.get("location")!, /\/auth\/login\?error=google/);

  // email_verified false: no session
  stubGoogle({ sub: `${sub}-2`, email: `${sub}-2@test.local`, emailVerified: false });
  ({ c, state } = await startFlow());
  const unverified = await c.get(`/api/auth/google/callback?code=abc&state=${state}`);
  assert.match(unverified.res.headers.get("location")!, /\/auth\/login\?error=google/);
  assert.equal((await c.get("/api/auth/me")).status, 401);
  assert.equal(await identityRepo.findByKindSubject("google", `${sub}-2`), null);
});

// ---------- rate limit ----------

test("rate limit: the 11th login attempt from one IP returns 429; disabled in other tests", async () => {
  const { client } = await startApp({ rateLimit: true });
  const c = client();
  const body = { email: uniqueEmail("rl"), password: "whatever it is" };
  for (let i = 0; i < 10; i++) {
    const r = await c.post("/api/auth/login", body);
    assert.equal(r.status, 401, `attempt ${i + 1}`);
  }
  const blocked = await c.post("/api/auth/login", body);
  assert.equal(blocked.status, 429);
  assert.equal(typeof blocked.json.message, "string");

  // /register shares the same per-IP budget rules (its own counter)
  const reg = await c.post("/api/auth/register", { email: uniqueEmail("rl2"), password: PASSWORD });
  assert.equal(reg.status, 201);
});

// ---------- pre-registration takeover ----------

const identityOf = async (email: string) => (await identityRepo.findPasswordByEmail(email))!;
const tokenAt = (i: number) => {
  const m = outbox[i]?.text.match(/token=([0-9a-f]+)/);
  assert.ok(m, `mail #${i} carries a link`);
  return m![1];
};
const loginCode = async (email: string, pw: string) => {
  try {
    await loginWithPassword(email, pw);
    return "ok";
  } catch (e) {
    return (e as AuthError).code;
  }
};

test("takeover: the attacker's password never survives the owner's verification", async () => {
  const email = uniqueEmail("hijack");
  await registerWithPassword({ email, password: "attacker password A" }); // attacker pre-registers
  await registerWithPassword({ email, password: "victim password B!!" }); // the owner signs up
  assert.equal(outbox.length, 2);

  // nothing is applied to the identity until a token is consumed
  assert.equal((await identityOf(email)).passwordHash, null);
  assert.equal((await identityOf(email)).emailVerifiedAt, null);

  assert.equal(await verifyEmail(tokenAt(1)), true); // the link in the owner's own mail
  const after = await identityOf(email);
  assert.ok(after.passwordHash && after.emailVerifiedAt, "password and verification set together");
  assert.equal(await loginCode(email, "attacker password A"), "invalid");
  assert.equal(await loginCode(email, "victim password B!!"), "ok");

  // the attacker's older link is still a valid token, but it can no longer replace anything
  assert.equal(await verifyEmail(tokenAt(0)), true);
  assert.equal(await loginCode(email, "attacker password A"), "invalid");
  assert.equal(await loginCode(email, "victim password B!!"), "ok");
});

test("takeover: opening the attacker's own link verifies with the attacker's password (documented)", async () => {
  // This only works if the mailbox owner opens the link from the attacker's sign-up: nothing the
  // server can tell apart. It is the same trust as any email-link verification.
  const email = uniqueEmail("hijack-own");
  await registerWithPassword({ email, password: "attacker password A" });
  await registerWithPassword({ email, password: "victim password B!!" });
  assert.equal(await verifyEmail(tokenAt(0)), true);
  assert.equal(await loginCode(email, "attacker password A"), "ok");
  assert.equal(await loginCode(email, "victim password B!!"), "invalid");
});

test("register: re-registering an unverified email with the same password works twice over", async () => {
  const email = uniqueEmail("again");
  await registerWithPassword({ email, password: PASSWORD });
  await registerWithPassword({ email, password: PASSWORD });
  assert.equal(outbox.length, 2);
  assert.notEqual(tokenAt(0), tokenAt(1));
  assert.equal(await prisma.verificationToken.count({ where: { identityId: (await identityOf(email)).id } }), 2);
  assert.equal(await loginCode(email, PASSWORD), "unverified");
  assert.equal(await verifyEmail(tokenAt(0)), true, "the earlier token stayed valid");
  assert.equal(await loginCode(email, PASSWORD), "ok");
});

test("login before verification: 403 only for a password that matches a live pending token", async () => {
  const email = uniqueEmail("pending");
  await registerWithPassword({ email, password: PASSWORD });
  assert.equal(await loginCode(email, PASSWORD), "unverified");
  assert.equal(await loginCode(email, "some other password"), "invalid");

  // once the token is expired nothing is left to match: same 401 as an unknown email
  await prisma.verificationToken.updateMany({
    where: { identityId: (await identityOf(email)).id },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  assert.equal(await loginCode(email, PASSWORD), "invalid");
});

// ---------- email on identities ----------

test("google: a new Google user and a migrated one both get their email in /auth/me", async () => {
  config.googleLoginRedirectUri = "http://localhost:3000/api/auth/google/callback";
  const { client } = await startApp();
  const flow = async (profile: Parameters<typeof stubGoogle>[0]) => {
    stubGoogle(profile);
    const c = client();
    const r = await c.get("/api/auth/google");
    const state = new URL(r.res.headers.get("location")!).searchParams.get("state")!;
    const cb = await c.get(`/api/auth/google/callback?code=abc&state=${state}`);
    assert.equal(cb.res.headers.get("location"), `${config.frontendUrl}/dashboard`);
    return (await c.get("/api/auth/me")).json.user;
  };

  const newSub = `${run}-gsub-mail-new`;
  const newEmail = `${run}-mail-new@test.local`;
  const fresh = await flow({ sub: newSub, email: newEmail.toUpperCase().replace("@TEST.LOCAL", "@Test.Local"), emailVerified: true, name: "New G" });
  assert.equal(fresh.email, newEmail);
  assert.equal(fresh.displayName, "New G");
  assert.equal((await identityRepo.findByKindSubject("google", newSub))!.email, newEmail);

  // migrated: subject == email before the first login
  const migratedEmail = `${run}-mail-migrated@test.local`;
  const account = await accountRepo.create({ displayName: `${run}-mail-migrated` });
  await prisma.loginIdentity.create({
    data: { workspaceId: account.workspaceId, accountId: account.id, kind: "google", subject: migratedEmail, email: migratedEmail, emailVerifiedAt: new Date() },
  });
  const migrated = await flow({ sub: `${run}-gsub-mail-migrated`, email: migratedEmail, emailVerified: true });
  assert.equal(migrated.id, account.id);
  assert.equal(migrated.email, migratedEmail, "the email survives the re-key to the sub");
  assert.equal((await identityRepo.findByKindSubject("google", `${run}-gsub-mail-migrated`))!.email, migratedEmail);
});

test("password login returns the lowercased email from the identity", async () => {
  const email = uniqueEmail("pwmail");
  await registerAndVerify(email.toUpperCase());
  assert.equal((await identityOf(email)).email, email);
});

// ---------- Google state is one-time ----------

test("google state: a failed callback burns the state; replaying it is refused before the exchange", async () => {
  config.googleLoginRedirectUri = "http://localhost:3000/api/auth/google/callback";
  const { client } = await startApp();
  const sub = `${run}-gsub-replay`;
  const c = client();
  const r = await c.get("/api/auth/google");
  const state = new URL(r.res.headers.get("location")!).searchParams.get("state")!;

  stubGoogle({ sub, email: `${sub}@test.local`, emailVerified: false });
  const first = await c.get(`/api/auth/google/callback?code=abc&state=${state}`);
  assert.match(first.res.headers.get("location")!, /error=google/);

  const calls = stubGoogle({ sub, email: `${sub}@test.local`, emailVerified: true });
  const replay = await c.get(`/api/auth/google/callback?code=abc&state=${state}`);
  assert.match(replay.res.headers.get("location")!, /error=google/);
  assert.equal(calls.length, 0);
  assert.equal((await c.get("/api/auth/me")).status, 401);
  assert.equal(await identityRepo.findByKindSubject("google", sub), null);
});

// ---------- mail ----------

test("mailer: console fallback in development, refused in production, SMTP not implemented", async () => {
  setMailTransport(null);
  const originalEnv = process.env.NODE_ENV;
  const originalHost = config.smtpHost;
  const log = mock.method(console, "log", () => {});
  try {
    config.smtpHost = undefined;
    process.env.NODE_ENV = "development";
    await sendMail("a@b.c", "subj", "link http://x/verify?token=abc");
    assert.equal(log.mock.calls.length, 1);
    assert.match(String(log.mock.calls[0].arguments[0]), /token=abc/);

    log.mock.resetCalls();
    process.env.NODE_ENV = "production";
    await assert.rejects(sendMail("a@b.c", "subj", "link http://x/verify?token=abc"), /SMTP_HOST/);
    assert.equal(log.mock.calls.length, 0, "nothing printed in production");

    config.smtpHost = "smtp.example";
    await assert.rejects(sendMail("a@b.c", "subj", "t"), /not implemented/);
  } finally {
    log.mock.restore();
    config.smtpHost = originalHost;
    if (originalEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalEnv;
  }
});

test("register: a failing mailer neither fails nor slows the response, and the link is not logged", async () => {
  const err = mock.method(console, "error", () => {});
  setMailTransport(async () => {
    throw new Error("smtp down");
  });
  try {
    const { client } = await startApp();
    const r = await client().post("/api/auth/register", { email: uniqueEmail("mailfail"), password: PASSWORD });
    assert.equal(r.status, 201);
    await new Promise((resolve) => setImmediate(resolve));
    const logged = err.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
    assert.match(logged, /Verification mail failed/);
    assert.doesNotMatch(logged, /smtp down/, "the error message is never logged");
    assert.doesNotMatch(logged, /token=|verify\?/);
  } finally {
    err.mock.restore();
  }
});

// ---------- password parameter caps ----------

test("password: new hashes use N=32768; absurd stored parameters are refused fast", async () => {
  assert.equal((await hashPassword("a long enough password")).split("$")[1], "32768");
  const salt = Buffer.alloc(16, 1).toString("base64");
  const key = Buffer.alloc(64, 2).toString("base64");
  for (const params of ["262144$8$1", "16384$32$1", "16384$8$8", "16384$8$0", "12345$8$1"]) {
    const t0 = Date.now();
    assert.equal(await verifyPassword("x", `scrypt$${params}$${salt}$${key}`), false, params);
    assert.ok(Date.now() - t0 < 1000, `${params} refused without hashing`);
  }
});

// ---------- rate limit details ----------

test("rate limit: /auth/register has its own counter; successful logins do not use up the login budget", async () => {
  const { client } = await startApp({ rateLimit: { limit: 3, windowMs: 60_000 } });
  const c = client();
  for (let i = 0; i < 3; i++) {
    assert.equal((await c.post("/api/auth/register", { email: uniqueEmail("rlreg"), password: PASSWORD })).status, 201);
  }
  const blocked = await c.post("/api/auth/register", { email: uniqueEmail("rlreg"), password: PASSWORD });
  assert.equal(blocked.status, 429);

  const email = uniqueEmail("rlok");
  await registerAndVerify(email);
  for (let i = 0; i < 5; i++) {
    assert.equal((await c.post("/api/auth/login", { email, password: PASSWORD })).status, 200, `login ${i + 1}`);
  }
  for (let i = 0; i < 3; i++) {
    assert.equal((await c.post("/api/auth/login", { email, password: "wrong password!!" })).status, 401);
  }
  assert.equal((await c.post("/api/auth/login", { email, password: "wrong password!!" })).status, 429);
});
