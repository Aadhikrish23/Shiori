import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { createServer } from "node:http";
import { prisma } from "../db/prisma";
import type { AuthInfo, FilesApi } from "../module/contract";
import { createModule } from "../module/createModule";
import { resolveCryptoSecret } from "../module/cryptoSecret";
import { openGoogleApp, parseGoogleClientFile } from "../module/googleApp";
import { runtime } from "../module/runtime";
import { setPublisher } from "../queue/publish";
import { setGoogleConnectClient } from "../services/connectionService";
import { errorHandler } from "../middlewares/errorHandler";
import { cleanupAccounts, listen } from "./helpers/fakes";
import { rebindBootstrap } from "./helpers/bootstrap";
import { testContext } from "./helpers/ctx";

// Installing inside Hina with nothing typed in: the encryption secret is made by Shiori, the Google app is uploaded once,
// and the redirect address comes from the browser.
const accounts: string[] = [];

afterEach(() => {
  setGoogleConnectClient(null);
  rebindBootstrap();
  setPublisher(null);
});

after(async () => {
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

const memoryFiles = () => {
  const data = new Map<string, Uint8Array>();
  const files: FilesApi = {
    async put(key, value) {
      data.set(key, value);
    },
    async get(key) {
      return data.get(key) ?? null;
    },
    async delete(key) {
      data.delete(key);
    },
  };
  return { files, data };
};

const CLIENT_ID = "123-abc.apps.googleusercontent.com";
const googleFile = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ web: { client_id: CLIENT_ID, client_secret: "uploaded-secret", ...extra } });
const ORIGIN = "https://hina.example.ts.net:4443";
const REDIRECT = `${ORIGIN}/app/shiori/connect/google`;

test("secret: made once, 32 bytes, then reused", async () => {
  const { files, data } = memoryFiles();
  const first = await resolveCryptoSecret(undefined, files);
  assert.equal(Buffer.byteLength(first), 32);
  assert.equal(await resolveCryptoSecret("  ", files), first);
  assert.equal(data.size, 1);
});

test("secret: a configured value wins and the files are not touched", async () => {
  const untouched: FilesApi = {
    put: async () => assert.fail("put"),
    get: async () => assert.fail("get"),
    delete: async () => assert.fail("delete"),
  };
  assert.equal(await resolveCryptoSecret("k".repeat(32), untouched), "k".repeat(32));
});

test("secret: an unreadable or damaged stored value stops and is never overwritten", async () => {
  const written: string[] = [];
  const failing: FilesApi = {
    put: async (key) => void written.push(key),
    get: async () => {
      throw new Error("disk");
    },
    delete: async () => {},
  };
  await assert.rejects(resolveCryptoSecret(undefined, failing), /disk/);
  assert.deepEqual(written, []);

  const { files, data } = memoryFiles();
  await files.put("keys/crypto-secret", Buffer.from("k".repeat(31)));
  await assert.rejects(resolveCryptoSecret(undefined, files), /32 bytes/);
  assert.equal(Buffer.from(data.get("keys/crypto-secret")!).length, 31);
});

test("google file: only a web application client is accepted", () => {
  assert.deepEqual(parseGoogleClientFile(googleFile({ redirect_uris: [REDIRECT] })), {
    clientId: CLIENT_ID,
    clientSecret: "uploaded-secret",
    redirectUris: [REDIRECT],
  });
  assert.deepEqual(parseGoogleClientFile(googleFile())?.redirectUris, []);
  for (const bad of [
    "not json",
    "null",
    JSON.stringify({ installed: { client_id: CLIENT_ID, client_secret: "s" } }),
    JSON.stringify({ web: { client_id: "someone", client_secret: "s" } }),
    JSON.stringify({ web: { client_id: CLIENT_ID } }),
  ]) {
    assert.equal(parseGoogleClientFile(bad), null, bad);
  }
});

test("google app: the first account to upload is the only one that can change it, also after a restart", async () => {
  const { files } = memoryFiles();
  const settings: { googleClientId?: string; googleClientSecret?: string } = {};
  const store = await openGoogleApp(files, settings);
  assert.deepEqual(store.status("first"), { configured: false, source: "none", canChange: true });
  assert.equal(await store.save("first", { clientId: CLIENT_ID, clientSecret: "one" }), true);
  assert.equal(settings.googleClientSecret, "one");
  assert.equal(await store.save("second", { clientId: CLIENT_ID, clientSecret: "two" }), false);
  assert.equal(await store.remove("second"), false);
  assert.equal(settings.googleClientSecret, "one");

  const restarted: typeof settings = {};
  const again = await openGoogleApp(files, restarted);
  assert.equal(restarted.googleClientSecret, "one");
  assert.deepEqual(again.status("second"), { configured: true, source: "file", canChange: false });
  assert.equal(await again.remove("first"), true);
  assert.equal(restarted.googleClientId, undefined);
  assert.deepEqual(again.status("second"), { configured: false, source: "none", canChange: true });
});

test("google app: two first uploads at once leave one owner", async () => {
  const { files } = memoryFiles();
  const store = await openGoogleApp(files, {});
  const results = await Promise.all(["a", "b"].map((u) => store.save(u, { clientId: CLIENT_ID, clientSecret: u })));
  assert.deepEqual(results, [true, false]);
});

test("google app: configured keys win and cannot be changed", async () => {
  const settings = { googleClientId: "configured", googleClientSecret: "configured" };
  const store = await openGoogleApp(memoryFiles().files, settings);
  assert.deepEqual(store.status("anyone"), { configured: true, source: "config", canChange: false });
  assert.equal(await store.save("anyone", { clientId: CLIENT_ID, clientSecret: "x" }), false);
  assert.equal(await store.remove("anyone"), false);
  assert.equal(settings.googleClientId, "configured");
});

// The module as Hina mounts it with no key filled in.
const bare = async () => {
  const t = testContext();
  const { files } = memoryFiles();
  const workspaceId = randomUUID();
  const users = { first: randomUUID(), second: randomUUID() };
  accounts.push(users.first, users.second);
  const auth = (userId: string): AuthInfo => ({ userId, workspaceId, roles: ["owner"] });
  const config = {
    ...t.ctx.config,
    CRYPTO_SECRET: undefined,
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined,
    GOOGLE_CONNECT_REDIRECT_URI: undefined,
  };
  const mod = await createModule({
    ...t.ctx,
    config,
    files,
    auth: { getAuth: (req) => auth((req as express.Request).header("x-user") === "second" ? users.second : users.first) },
  });
  const app = express();
  app.use(express.json());
  app.use(mod.router as unknown as express.Router);
  app.use(errorHandler);
  const server = createServer(app);
  const base = await listen(server);
  const call = async (method: string, path: string, body?: unknown, user = "first") => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", "x-user": user },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : undefined };
  };
  return {
    call,
    down: async () => {
      server.closeAllConnections();
      server.close();
      await mod.onShutdown();
      await t.standaloneDb.close();
    },
  };
};

test("no keys: the module starts, and connect says Google is not set up", async () => {
  const m = await bare();
  try {
    assert.equal(Buffer.byteLength(runtime().settings.cryptoSecret), 32);
    const status = await m.call("GET", `/api/setup/google?origin=${encodeURIComponent(ORIGIN)}`);
    assert.deepEqual(status.body, { configured: false, source: "none", canChange: true, redirectUri: REDIRECT });
    const link = await m.call("POST", "/api/connections/google/link", { origin: ORIGIN });
    assert.equal(link.status, 409);
    assert.equal(link.body.code, "google_not_set_up");
  } finally {
    await m.down();
  }
});

test("upload, then connect: the browser's address reaches Google and the code exchange", async () => {
  const m = await bare();
  try {
    const put = await m.call("PUT", "/api/setup/google", { file: googleFile({ redirect_uris: [REDIRECT] }), origin: ORIGIN });
    assert.deepEqual(put.body, { configured: true, redirectListed: true });

    const link = await m.call("POST", "/api/connections/google/link", { origin: ORIGIN });
    assert.equal(link.status, 200);
    const url = new URL(link.body.url);
    assert.equal(url.searchParams.get("client_id"), CLIENT_ID);
    assert.equal(url.searchParams.get("redirect_uri"), REDIRECT);

    let exchanged: string | undefined;
    setGoogleConnectClient({
      exchangeCode: async (_code, redirectUri) => {
        exchanged = redirectUri;
        throw new Error("stop here");
      },
      revoke: async () => {},
    });
    const done = await m.call("POST", "/api/connections/google/complete", { code: "c", state: url.searchParams.get("state") });
    assert.equal(done.body.code, "google_failed");
    assert.equal(exchanged, REDIRECT);

    const status = await m.call("GET", "/api/setup/google", undefined, "second");
    assert.equal(status.body.canChange, false);
    assert.doesNotMatch(status.text, /uploaded-secret/);
  } finally {
    await m.down();
  }
});

test("setup refusals: wrong file, another account, address not listed, bad origin", async () => {
  const m = await bare();
  try {
    const bad = await m.call("PUT", "/api/setup/google", { file: "{}", origin: ORIGIN });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "bad_file");

    const ok = await m.call("PUT", "/api/setup/google", { file: googleFile(), origin: ORIGIN });
    assert.deepEqual(ok.body, { configured: true, redirectListed: false });

    const other = await m.call("PUT", "/api/setup/google", { file: googleFile(), origin: ORIGIN }, "second");
    assert.equal(other.status, 403);
    assert.equal((await m.call("DELETE", "/api/setup/google", undefined, "second")).status, 403);

    for (const origin of ["http://hina.example.ts.net", `${ORIGIN}/elsewhere`, "javascript:alert(1)", 7, undefined]) {
      const link = await m.call("POST", "/api/connections/google/link", { origin });
      assert.equal(link.status, 400, String(origin));
      assert.equal(link.body.code, "bad_origin");
    }
    assert.equal((await m.call("POST", "/api/connections/google/link", { origin: "http://localhost:4000" })).status, 200);

    assert.equal((await m.call("DELETE", "/api/setup/google")).status, 204);
  } finally {
    await m.down();
  }
});
