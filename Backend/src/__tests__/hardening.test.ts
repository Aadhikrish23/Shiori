import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { request, createServer, type Server } from "node:http";
import { io as connect, type Socket } from "socket.io-client";
import { prisma } from "../db/prisma";
import { config, parseTrustProxy } from "../config";
import { validateConfig } from "../config/validate";
import { createApp } from "../app";
import { initSocket } from "../config/socket";
import { errorHandler } from "../middlewares/errorHandler";
import { setMailTransport } from "../services/mailer";
import { registerWithPassword, verifyEmail } from "../services/authService";
import { PASSWORD, cleanupAccounts, listen, newRun } from "./helpers/fakes";

// Deployment and request-hardening behaviour: config, proxy trust, origin checks, error bodies,
// the sign-up mail line. Accounts created here are deleted afterwards.
const run = newRun("h");
const accounts: string[] = [];
const servers: Server[] = [];
const sockets: Socket[] = [];

after(async () => {
  setMailTransport(null);
  for (const s of sockets) s.close();
  for (const s of servers) s.close();
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; text: string; json: any };

// fetch refuses some headers a test needs to set (Origin, X-Forwarded-*): go through node:http.
const send = (
  base: string,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const req = request(base + path, { method, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        let json: any = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          /* not json */
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });

const JSON_HEADERS = { "content-type": "application/json" };

const serve = async (app: express.Express) => {
  const server = createServer(app);
  servers.push(server);
  return listen(server);
};

const frontend = new URL(config.frontendUrl).origin;

// ---------- B4: startup validation ----------

const goodEnv = (): NodeJS.ProcessEnv => ({
  GOOGLE_CLIENT_ID: "id",
  GOOGLE_CLIENT_SECRET: "secret-value-1",
  GOOGLE_LOGIN_REDIRECT_URI: "http://localhost:3000/api/auth/google/callback",
  GOOGLE_CONNECT_REDIRECT_URI: "http://localhost:3000/api/connections/google/callback",
  CRYPTO_SECRET: "k".repeat(32),
  DATABASE_URL: "postgres://u:p@localhost/db",
});

const problemOf = (env: NodeJS.ProcessEnv): string => {
  try {
    validateConfig(env);
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};

test("validateConfig accepts a complete environment and names every missing variable otherwise", () => {
  assert.equal(problemOf(goodEnv()), "");

  const msg = problemOf({});
  for (const name of [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_LOGIN_REDIRECT_URI",
    "GOOGLE_CONNECT_REDIRECT_URI",
    "CRYPTO_SECRET",
    "DATABASE_URL",
  ]) {
    assert.ok(msg.includes(name), `${name} named`);
  }
  assert.ok(!msg.includes("SESSION_SECRET"), "not required outside production");

  const prod = problemOf({ ...goodEnv(), NODE_ENV: "production" });
  assert.ok(prod.includes("SESSION_SECRET") && prod.includes("FRONTEND_URL"));
  assert.equal(problemOf({ ...goodEnv(), NODE_ENV: "production", SESSION_SECRET: "s", FRONTEND_URL: "https://x.test" }), "");

  const blank = problemOf({ ...goodEnv(), GOOGLE_CLIENT_ID: "  " });
  assert.ok(blank.includes("GOOGLE_CLIENT_ID"));
});

test("validateConfig: CRYPTO_SECRET must be exactly 32 bytes, and no value is ever printed", () => {
  for (const bad of ["short-secret-value", "k".repeat(33)]) {
    const msg = problemOf({ ...goodEnv(), CRYPTO_SECRET: bad });
    assert.ok(msg.includes("CRYPTO_SECRET") && msg.includes("32 bytes"));
    assert.ok(!msg.includes(bad), "the value is not in the message");
  }
  // 32 bytes, not 32 characters
  assert.equal(problemOf({ ...goodEnv(), CRYPTO_SECRET: "é".repeat(15) + "kk" }), "");
  assert.ok(problemOf({ ...goodEnv(), CRYPTO_SECRET: "é".repeat(32) }).includes("32 bytes"));

  const msg = problemOf({ ...goodEnv(), GOOGLE_CLIENT_SECRET: "", DATABASE_URL: "" });
  assert.ok(!msg.includes("secret-value-1"));
});

test("validateConfig: the old redirect names point to the new ones", () => {
  const { GOOGLE_LOGIN_REDIRECT_URI, GOOGLE_CONNECT_REDIRECT_URI, ...rest } = goodEnv();
  void GOOGLE_LOGIN_REDIRECT_URI;
  void GOOGLE_CONNECT_REDIRECT_URI;

  const old = problemOf({ ...rest, GOOGLE_REDIRECT_URI: "http://old/one", GMAIL_REDIRECT_URI: "http://old/two" });
  assert.ok(old.includes("GOOGLE_LOGIN_REDIRECT_URI") && old.includes("GOOGLE_CONNECT_REDIRECT_URI"));
  assert.ok(old.includes("renamed to GOOGLE_LOGIN_REDIRECT_URI / GOOGLE_CONNECT_REDIRECT_URI"));
  assert.ok(!old.includes("http://old"), "old values are not printed");

  const missingOnly = problemOf(rest);
  assert.ok(missingOnly.includes("GOOGLE_LOGIN_REDIRECT_URI") && !missingOnly.includes("renamed"));

  // old names left over next to the new ones are harmless
  assert.equal(problemOf({ ...goodEnv(), GOOGLE_REDIRECT_URI: "x", GMAIL_REDIRECT_URI: "y" }), "");
});

// ---------- B1: trust proxy ----------

test("TRUST_PROXY parses to a hop count and is off when unset or invalid", () => {
  assert.equal(parseTrustProxy(undefined), undefined);
  assert.equal(parseTrustProxy(""), undefined);
  assert.equal(parseTrustProxy("abc"), undefined);
  assert.equal(parseTrustProxy("0"), undefined);
  assert.equal(parseTrustProxy("-1"), undefined);
  assert.equal(parseTrustProxy("1"), 1);
  assert.equal(parseTrustProxy("2"), 2);
});

const productionApp = (trustProxy?: number) => {
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = "production"; // the cookie's `secure` flag is decided when the app is built
  try {
    return createApp({ legacyRoutes: false, rateLimit: false, sessionSecret: "test-secret", trustProxy }).app;
  } finally {
    if (before === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = before;
  }
};

const makeAccountWithPassword = async (email: string) => {
  let token = "";
  setMailTransport(async (_to, _s, text) => {
    token = text.match(/token=([0-9a-f]+)/)?.[1] ?? "";
  });
  await registerWithPassword({ email, password: PASSWORD });
  assert.equal(await verifyEmail(token), true);
  const identity = await prisma.loginIdentity.findFirst({ where: { email } });
  accounts.push(identity!.accountId);
};

test("production session cookie: secure, and only set behind a trusted TLS proxy", async () => {
  const email = `${run}-proxy@test.local`;
  await makeAccountWithPassword(email);
  const login = JSON.stringify({ email, password: PASSWORD });
  const https = { ...JSON_HEADERS, "x-forwarded-proto": "https" };

  // TRUST_PROXY=1: X-Forwarded-Proto is believed, the secure cookie is issued
  const trusted = await serve(productionApp(1));
  const ok = await send(trusted, "POST", "/api/auth/login", https, login);
  assert.equal(ok.status, 200);
  const cookie = [ok.headers["set-cookie"]].flat().join(";");
  assert.match(cookie, /connect\.sid=/);
  assert.match(cookie, /Secure/i);
  assert.match(cookie, /HttpOnly/i);

  // no TRUST_PROXY: the same request looks like plain http, so no session cookie is sent at all
  const untrusted = await serve(productionApp());
  const bad = await send(untrusted, "POST", "/api/auth/login", https, login);
  assert.equal(bad.status, 200);
  assert.equal(bad.headers["set-cookie"], undefined);

  // trusted proxy but plain http from the client: still nothing
  const plain = await send(trusted, "POST", "/api/auth/login", JSON_HEADERS, login);
  assert.equal(plain.headers["set-cookie"], undefined);
});

// ---------- B2: sign-up mail outside development ----------

test("outside development a password sign-up logs one clear line (no address) and still answers 201", async () => {
  setMailTransport(null);
  const email = `${run}-nomail@test.local`;
  const app = createApp({ legacyRoutes: false, rateLimit: false }).app;
  const base = await serve(app);

  const lines: string[] = [];
  const originalError = console.error;
  const before = process.env.NODE_ENV;
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  process.env.NODE_ENV = "production";
  let res: Reply;
  try {
    res = await send(base, "POST", "/api/auth/register", JSON_HEADERS, JSON.stringify({ email, password: PASSWORD }));
  } finally {
    if (before === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = before;
    console.error = originalError;
    const identity = await prisma.loginIdentity.findFirst({ where: { email } });
    if (identity) accounts.push(identity.accountId);
  }

  assert.equal(res.status, 201);
  assert.deepEqual(res.json, { message: "Check your inbox for a link to confirm your email address." });
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0], /SMTP is not implemented/);
  assert.ok(!lines[0].includes(email) && !lines[0].includes("token="));
});

// ---------- B5: error handler ----------

test("malformed JSON is a 400 and an oversized body a 413, both as { message }", async () => {
  const base = await serve(createApp({ legacyRoutes: false, rateLimit: false }).app);

  const bad = await send(base, "POST", "/api/auth/login", JSON_HEADERS, "{not json");
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.json, { message: "Malformed request" });

  const big = await send(base, "POST", "/api/auth/login", JSON_HEADERS, JSON.stringify({ pad: "x".repeat(200_000) }));
  assert.equal(big.status, 413);
  assert.deepEqual(big.json, { message: "Request too large" });
});

test("any other error is a 500 { message: 'Something went wrong' } that leaks nothing", async () => {
  const app = express();
  app.get("/boom", () => {
    throw new Error("secret detail: db password hunter2");
  });
  app.use(errorHandler);
  const originalError = console.error;
  console.error = () => {};
  try {
    const r = await send(await serve(app), "GET", "/boom");
    assert.equal(r.status, 500);
    assert.deepEqual(r.json, { message: "Something went wrong" });
  } finally {
    console.error = originalError;
  }
});

test("an upstream client error (axios or gaxios, any 4xx status) is a plain 500, never passed through", async () => {
  const app = express();
  const upstream = (status: number, extra: object = {}) =>
    Object.assign(new Error(`Request failed with status code ${status}`), { status, isAxiosError: true, ...extra });
  app.get("/u401", () => {
    throw upstream(401, { response: { status: 401 } });
  });
  app.get("/u429", () => {
    throw upstream(429, { response: { status: 429 } });
  });
  app.get("/u403", () => {
    throw Object.assign(new Error("insufficient permissions"), { code: 403, statusCode: 403, status: 403 });
  });
  app.use(errorHandler);
  const base = await serve(app);
  const originalError = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  try {
    for (const path of ["/u401", "/u429", "/u403"]) {
      const r = await send(base, "GET", path);
      assert.equal(r.status, 500, path);
      assert.deepEqual(r.json, { message: "Something went wrong" }, path);
    }
  } finally {
    console.error = originalError;
  }
  assert.equal(logged.length, 3, "the detail is logged");
});

// ---------- B6: origin check ----------

test("state-changing requests from another origin are 403; no Origin and the frontend's own pass", async () => {
  const base = await serve(createApp({ legacyRoutes: false, rateLimit: false }).app);

  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const r = await send(base, method, "/api/auth/logout", { origin: "https://evil.test" });
    assert.equal(r.status, 403, method);
    assert.deepEqual(r.json, { message: "Forbidden" });
  }
  // "null" is what a sandboxed frame sends
  assert.equal((await send(base, "POST", "/api/auth/logout", { origin: "null" })).status, 403);
  // a look-alike of the frontend origin is another origin
  assert.equal((await send(base, "POST", "/api/auth/logout", { origin: `${frontend}.evil.test` })).status, 403);

  assert.equal((await send(base, "POST", "/api/auth/logout")).status, 204);
  assert.equal((await send(base, "POST", "/api/auth/logout", { origin: frontend })).status, 204);
  // reads are not state-changing
  assert.equal((await send(base, "GET", "/api/auth/me", { origin: "https://evil.test" })).status, 401);
});

// ---------- B7: socket handshake ----------

const connected = (s: Socket) =>
  new Promise<void>((resolve, reject) => {
    s.once("connect", () => resolve());
    s.once("connect_error", reject);
  });

test("a socket handshake from another origin is refused; the frontend's and one without Origin get through", async () => {
  const { app, sessionMiddleware } = createApp({ legacyRoutes: false, rateLimit: false });
  const http = createServer(app);
  servers.push(http);
  const io = initSocket(http, sessionMiddleware);
  const base = await listen(http);
  const open = (origin?: string) => {
    const s = connect(base, {
      transports: ["websocket"],
      reconnection: false,
      ...(origin ? { extraHeaders: { origin } } : {}),
    });
    sockets.push(s);
    return s;
  };

  try {
    await assert.rejects(connected(open("https://evil.test")));
    await assert.rejects(connected(open("null")));
    await connected(open(frontend));
    await connected(open());
  } finally {
    await io.close();
  }
});

// ---------- B10: the connect link without a session ----------

test("opening the Google connect link in a browser without a session goes to the sign-in page; XHR gets 401", async () => {
  const base = await serve(createApp({ legacyRoutes: false, rateLimit: false }).app);
  const path = "/api/connections/google/start";

  const nav = await send(base, "GET", path, {
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  });
  assert.equal(nav.status, 302);
  assert.equal(nav.headers.location, `${config.frontendUrl}/auth/login`);

  for (const accept of ["application/json", "application/json, text/plain, */*", "*/*"]) {
    const r = await send(base, "GET", path, { accept });
    assert.equal(r.status, 401, accept);
    assert.deepEqual(r.json, { message: "Unauthorized" });
  }
  assert.equal((await send(base, "GET", path)).status, 401);

  // the other connection routes never redirect
  const other = await send(base, "GET", "/api/connections", { accept: "text/html" });
  assert.equal(other.status, 401);
});
