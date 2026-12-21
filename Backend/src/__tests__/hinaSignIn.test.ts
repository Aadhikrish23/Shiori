// Sign in with Hina (standalone), driven over real HTTP against the fake Hina of helpers/fakeHina.ts.
import { test, before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import session from "express-session";
import { prisma } from "../db/prisma";
import { config } from "../config";
import * as identityRepo from "../repositories/identityRepo";
import * as accountRepo from "../repositories/accountRepo";
import { createApp } from "../app";
import { createHinaVerifier } from "../standalone/hinaAuth";
import { startFakeHina, FakeHina } from "./helpers/fakeHina";

const run = `t${Date.now()}`;
const servers: Server[] = [];
const subs: string[] = [];
let hina: FakeHina;

before(async () => {
  hina = await startFakeHina();
});
beforeEach(() => {
  hina.state.sub = `${run}-${randomUUID()}`;
  hina.state.mint = {};
  hina.state.failRevoke = false;
  hina.state.codeTtlMs = 60_000;
  subs.push(hina.state.sub);
});
after(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
  await hina.close();
  await prisma.account.deleteMany({ where: { identities: { some: { subject: { startsWith: run } } } } });
  await prisma.$disconnect();
});

const startApp = async (opts: Parameters<typeof createApp>[0] = {}) => {
  const { app } = createApp({
    legacyRoutes: false,
    rateLimit: false,
    hina: { url: hina.url, clientId: hina.clientId, redirectUri: hina.redirectUri },
    ...opts,
  });
  const server = app.listen(0);
  servers.push(server);
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  class Client {
    cookie = "";
    async get(path: string) {
      const res = await fetch(base + path, { redirect: "manual", headers: this.cookie ? { cookie: this.cookie } : {} });
      for (const sc of res.headers.getSetCookie()) this.cookie = sc.split(";")[0];
      const text = await res.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not json */
      }
      return { status: res.status, location: res.headers.get("location") ?? "", json };
    }

    /** start -> Hina -> the callback URL Hina sends the browser back to (not yet requested). */
    async toHina(query = "") {
      const start = await this.get(`/api/auth/hina${query}`);
      assert.equal(start.status, 302);
      const authorize = await fetch(start.location, { redirect: "manual" });
      assert.equal(authorize.status, 302, "Hina accepts the request");
      const back = new URL(authorize.headers.get("location")!);
      return { authorizeUrl: new URL(start.location), callback: back.pathname + back.search };
    }

    async signIn(query = "") {
      return this.get((await this.toHina(query)).callback);
    }
  }
  return { client: () => new Client() };
};

const dashboard = () => `${config.frontendUrl}/dashboard`;
const loginError = () => `${config.frontendUrl}/auth/login?error=hina`;
const settings = (q: string) => `${config.frontendUrl}/settings?hina=${q}`;

const identityOf = (sub: string) => identityRepo.findByKindSubject("hina", sub);

/** A signed-in account made the old way (no password flow needed: a verified password identity and a login). */
const passwordUser = async (app: Awaited<ReturnType<typeof startApp>>) => {
  // Signs in through Hina as a throwaway person, so the session belongs to a fresh account.
  const client = app.client();
  const before = hina.state.sub;
  const sub = `${run}-owner-${randomUUID()}`;
  hina.state.sub = sub;
  await client.signIn();
  hina.state.sub = before;
  return { client, accountId: (await identityOf(sub))!.accountId };
};

test("hina: routes are not mounted and /api/auth/providers says hina false when unconfigured", async () => {
  const off = (await startApp({ hina: undefined })).client();
  assert.deepEqual((await off.get("/api/auth/providers")).json, { password: true, google: true, hina: false });
  assert.equal((await off.get("/api/auth/hina")).status, 404);
  assert.equal((await off.get("/api/auth/hina/callback?code=a&state=b")).status, 404);
  const on = (await startApp()).client();
  assert.deepEqual((await on.get("/api/auth/providers")).json, { password: true, google: true, hina: true });
});

test("hina start: redirects to Hina with an S256 challenge and a state kept in the session, no cookie of its own", async () => {
  const client = (await startApp()).client();
  const { authorizeUrl } = await client.toHina();
  assert.equal(authorizeUrl.origin + authorizeUrl.pathname, `${hina.url}/hina/oauth/authorize`);
  assert.equal(authorizeUrl.searchParams.get("code_challenge_method"), "S256");
  assert.ok(authorizeUrl.searchParams.get("code_challenge"));
  assert.ok(authorizeUrl.searchParams.get("state"));
  assert.match(client.cookie, /^connect\.sid=/);
  assert.ok(!client.cookie.includes(authorizeUrl.searchParams.get("state")!));
});

test("hina callback: wrong, missing, reused or expired state goes to ?error=hina and exchanges nothing", async () => {
  const app = await startApp();
  const client = app.client();
  const refused = async (path: string) => {
    const before = hina.state.tokenRequests;
    const res = await client.get(path);
    assert.equal(res.location, loginError(), path);
    assert.equal(hina.state.tokenRequests, before, "nothing exchanged");
  };

  const wrong = await client.toHina();
  await refused(wrong.callback.replace(/state=[^&]+/, "state=nope"));
  await refused(wrong.callback); // the one presentation used the state up

  const missing = await client.toHina();
  await refused(missing.callback.replace(/&state=[^&]+/, ""));

  const reused = await client.toHina();
  assert.equal((await client.get(reused.callback)).location, dashboard());
  await refused(reused.callback);

  const stale = await app.client().toHina();
  await refused(stale.callback); // another browser's state

  const old = await client.toHina();
  const realNow = Date.now.bind(Date);
  const clock = mock.method(Date, "now", () => realNow() + 11 * 60_000);
  try {
    await refused(old.callback);
  } finally {
    clock.mock.restore();
  }
});

test("hina callback: first sign-in creates an account with a hina identity and no email; the second reuses it", async () => {
  const app = await startApp();
  const first = app.client();
  assert.equal((await first.signIn()).location, dashboard());
  const identity = (await identityOf(hina.state.sub))!;
  assert.equal(identity.email, null);
  const me = (await first.get("/api/auth/me")).json.user;
  assert.equal(me.id, identity.accountId);
  assert.equal(me.email, null);

  const second = app.client();
  assert.equal((await second.signIn()).location, dashboard());
  assert.equal((await second.get("/api/auth/me")).json.user.id, identity.accountId);
  assert.equal(await prisma.loginIdentity.count({ where: { subject: hina.state.sub } }), 1);
});

test("hina callback: an existing Shiori account with the same email is NOT merged", async () => {
  // Hina's token carries no email, so the only key is the Hina user id: even an identity whose subject equals it is apart.
  const account = await accountRepo.create({ displayName: "Old" });
  await identityRepo.createGoogle(account.id, hina.state.sub, `${run}-same@test.local`);
  const client = (await startApp()).client();
  await client.signIn();
  const identity = (await identityOf(hina.state.sub))!;
  assert.notEqual(identity.accountId, account.id);
});

test("hina link: the signed-in account gets the identity; the same Hina user on a second account is refused", async () => {
  const app = await startApp();
  const a = await passwordUser(app);
  assert.equal((await a.client.signIn("?link=1")).location, settings("linked"));
  assert.equal((await identityOf(hina.state.sub))!.accountId, a.accountId);
  assert.equal((await a.client.signIn("?link=1")).location, settings("linked"), "linking again is harmless");

  const b = await passwordUser(app);
  assert.equal((await b.client.signIn("?link=1")).location, settings("taken"));
  assert.equal((await identityOf(hina.state.sub))!.accountId, a.accountId);
  assert.equal((await b.client.get("/api/auth/me")).json.user.id, b.accountId, "still signed in as itself");
});

test("hina link: a session that changed between start and callback links nothing", async () => {
  const app = await startApp();
  const a = await passwordUser(app);
  const { callback } = await a.client.toHina("?link=1");
  // The same browser signs out before Hina sends it back.
  a.client.cookie = "";
  assert.equal((await a.client.get(callback)).location, loginError());
  assert.equal(await identityOf(hina.state.sub), null);
});

test("hina link: link=1 without a session is a plain sign-in", async () => {
  const client = (await startApp()).client();
  assert.equal((await client.signIn("?link=1")).location, dashboard());
  assert.ok(await identityOf(hina.state.sub));
});

test("hina callback: access and refresh tokens are stored nowhere and not logged", async () => {
  const stored = mock.method(session.MemoryStore.prototype, "set");
  const logged: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    mock.method(console, level, (...args: unknown[]) => void logged.push(args.map((a) => JSON.stringify(a)).join(" "))),
  );
  try {
    const client = (await startApp()).client();
    await client.signIn();
    hina.state.mint = { aud: "someone-else" }; // and a failing one, which logs
    await client.signIn();
    const rows = await prisma.loginIdentity.findMany({ where: { subject: { startsWith: run } }, include: { account: true } });
    const haystack = JSON.stringify([stored.mock.calls.map((c) => c.arguments[1]), rows]) + logged.join("\n");
    assert.ok(hina.issued.length >= 4);
    for (const token of hina.issued) assert.ok(!haystack.includes(token), "a token was kept or logged");
    assert.ok(logged.length > 0, "the failure was logged");
  } finally {
    stored.mock.restore();
    for (const s of spies) s.mock.restore();
  }
});

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(cond());
};

test("hina callback: revoke is called once, and its failure does not fail the sign-in", async () => {
  hina.state.failRevoke = true;
  const before = hina.revoked.length;
  const client = (await startApp()).client();
  assert.equal((await client.signIn()).location, dashboard());
  await until(() => hina.revoked.length === before + 1);
  assert.equal(hina.revoked[hina.revoked.length - 1], hina.issued[hina.issued.length - 1], "the refresh token");
});

test("hina callback: a token with the wrong audience, issuer or signature, or an expired one, is refused", async () => {
  const app = await startApp();
  for (const mint of [{ aud: "x" }, { iss: "x" }, { wrongKey: true }, { expiresInSec: -60 }]) {
    hina.state.mint = mint;
    const client = app.client();
    assert.equal((await client.signIn()).location, loginError(), JSON.stringify(mint));
    assert.equal((await client.get("/api/auth/me")).status, 401);
  }
  assert.equal(await identityOf(hina.state.sub), null);
});

test("hina callback: failures count against the login rate limit, successes do not", async () => {
  const app = await startApp({ rateLimit: { limit: 2, windowMs: 60_000 } });
  const client = app.client();
  for (let i = 0; i < 3; i++) assert.equal((await client.signIn()).status, 302, "successes are free");
  for (let i = 0; i < 2; i++) assert.equal((await client.get("/api/auth/hina/callback?code=a&state=b")).status, 302);
  assert.equal((await client.get("/api/auth/hina/callback?code=a&state=b")).status, 429);
});

// ---- the fake and the copied helper --------------------------------------------------------------------------------

test("fake hina: authorize rejects an unregistered redirect_uri; a code works once, with the right verifier, in time", async () => {
  const authorize = (redirect: string) =>
    fetch(
      `${hina.url}/hina/oauth/authorize?response_type=code&client_id=shiori-web&code_challenge_method=S256&state=s&code_challenge=${"x".repeat(43)}&redirect_uri=${encodeURIComponent(redirect)}`,
      { redirect: "manual" },
    );
  assert.equal((await authorize("https://evil.test/cb")).status, 400);
  const app = await startApp();
  const expired = app.client();
  hina.state.codeTtlMs = -1;
  assert.equal((await expired.signIn()).location, loginError(), "an expired code is refused");

  const code = new URL((await authorize(hina.redirectUri)).headers.get("location")!).searchParams.get("code")!;
  const res = await fetch(`${hina.url}/hina/oauth/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: "shiori-web", code, redirect_uri: hina.redirectUri, code_verifier: "wrong" }),
  });
  assert.equal(res.status, 400);
  assert.equal(hina.codes.has(code), false, "used up");
});

test("helper contract: createHinaVerifier accepts the fake's token and rejects wrong iss, aud, alg, kid and expiry", async () => {
  const verifier = createHinaVerifier({ hinaUrl: hina.url });
  const sub = "u1";
  assert.equal((await verifier.verify(await hina.mintAccessToken({ sub })))?.userId, sub);
  const none = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ sub, wid: "w", iss: "hina", aud: "hina" })).toString("base64url")}.`;
  for (const token of [
    await hina.mintAccessToken({ sub, iss: "x" }),
    await hina.mintAccessToken({ sub, aud: "x" }),
    await hina.mintAccessToken({ sub, kid: "other" }),
    await hina.mintAccessToken({ sub, expiresInSec: -60 }),
    none,
  ]) {
    assert.equal(await verifier.verify(token), null);
  }
});
