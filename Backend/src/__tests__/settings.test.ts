import { test } from "node:test";
import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import axios from "axios";
import { settingsFrom, SettingsError } from "../module/settings";
import { bindRuntime, runtime, unbindRuntime, log, RuntimeNotBound } from "../module/runtime";
import { encrypt, decrypt } from "../utils/crypto";
import { suggestReply } from "../services/aiService";
import { AiUnavailable } from "../services/aiErrors";
import { startFakeAi } from "./helpers/fakeAi";

const KEY = "0123456789abcdef0123456789abcdef";
const good = {
  CRYPTO_SECRET: KEY,
  GOOGLE_CLIENT_ID: "client-id-VALUE",
  GOOGLE_CLIENT_SECRET: "client-secret-VALUE",
  GOOGLE_CONNECT_REDIRECT_URI: "http://localhost:3000/cb",
};

// Runs `fn` with the bound runtime's settings overridden, and puts the original binding back.
const withSettings = async (over: Partial<ReturnType<typeof settingsFrom>>, fn: () => Promise<void> | void) => {
  const original = runtime();
  bindRuntime({ ...original, settings: { ...original.settings, ...over } });
  try {
    await fn();
  } finally {
    bindRuntime(original);
  }
};

const input = { email: { subject: "Lunch?", sender: "Pat <pat@x.test>", body: "Free Friday?" }, tone: "friendly" as const };

test("settings: missing required keys are listed by name only", () => {
  assert.throws(
    () => settingsFrom({ GOOGLE_CLIENT_ID: "client-id-VALUE" }),
    (e: unknown) =>
      e instanceof SettingsError &&
      e.message.includes("CRYPTO_SECRET") &&
      e.message.includes("GOOGLE_CLIENT_SECRET") &&
      !e.message.includes("GOOGLE_CLIENT_ID") &&
      !e.message.includes("client-id-VALUE"),
  );
  // Blank counts as missing, and half a Google app is reported.
  assert.throws(() => settingsFrom({ ...good, GOOGLE_CLIENT_ID: "   " }), /GOOGLE_CLIENT_ID/);
});

test("settings: the Google app and the redirect address may be left out", () => {
  const s = settingsFrom({ CRYPTO_SECRET: KEY });
  assert.deepEqual([s.googleClientId, s.googleClientSecret, s.googleConnectRedirectUri], [undefined, undefined, undefined]);
});

test("settings: CRYPTO_SECRET of 31 bytes is refused", () => {
  const short = "k".repeat(31);
  assert.throws(
    () => settingsFrom({ ...good, CRYPTO_SECRET: short }),
    (e: unknown) => e instanceof SettingsError && e.message.includes("CRYPTO_SECRET") && !e.message.includes(short),
  );
  assert.throws(() => settingsFrom({ ...good, CRYPTO_SECRET: "k".repeat(33) }), /CRYPTO_SECRET/);
  // Bytes, not characters: 15 two-byte letters + 2 = 32 bytes.
  assert.equal(settingsFrom({ ...good, CRYPTO_SECRET: "é".repeat(15) + "kk" }).cryptoSecret.length, 17);
});

test("settings: optional keys default (aiReplyTimeoutMs 45000, conformanceProbe false)", () => {
  const s = settingsFrom(good);
  assert.equal(s.aiReplyTimeoutMs, 45000);
  assert.equal(s.conformanceProbe, false);
  assert.equal(s.aiServiceUrl, undefined);
  assert.equal(s.googleClientId, "client-id-VALUE");
  assert.equal(s.googleConnectRedirectUri, "http://localhost:3000/cb");
  const set = settingsFrom({ ...good, AI_SERVICE_URL: "http://ai:8000", AI_REPLY_TIMEOUT_MS: "1234", CONFORMANCE_PROBE: "true" });
  assert.equal(set.aiServiceUrl, "http://ai:8000");
  assert.equal(set.aiReplyTimeoutMs, 1234);
  assert.equal(set.conformanceProbe, true);
  // Not a positive number: the default.
  for (const bad of ["not a number", "0", "-5", ""]) assert.equal(settingsFrom({ ...good, AI_REPLY_TIMEOUT_MS: bad }).aiReplyTimeoutMs, 45000);
});

test("runtime: runtime() and log() throw RuntimeNotBound before bind", () => {
  const original = runtime();
  unbindRuntime();
  try {
    assert.throws(() => runtime(), RuntimeNotBound);
    assert.throws(() => log(), RuntimeNotBound);
  } finally {
    bindRuntime(original);
  }
  assert.equal(log(), original.logger);
});

test("crypto: a value encrypted by the previous implementation decrypts", async () => {
  // The old implementation, rebuilt here: aes-256-cbc, key = the secret's bytes, `ivhex:cipherhex`, fixed iv.
  const iv = Buffer.from("00112233445566778899aabbccddeeff", "hex");
  const cipher = nodeCrypto.createCipheriv("aes-256-cbc", Buffer.from(KEY), iv);
  const vector = iv.toString("hex") + ":" + Buffer.concat([cipher.update("ya29.old-token"), cipher.final()]).toString("hex");
  await withSettings({ cryptoSecret: KEY }, () => {
    assert.equal(decrypt(vector), "ya29.old-token");
    // And what we write has the same format.
    const out = encrypt("ya29.new-token");
    assert.match(out, /^[0-9a-f]{32}:[0-9a-f]+$/);
    const [ivHex, body] = out.split(":");
    const d = nodeCrypto.createDecipheriv("aes-256-cbc", Buffer.from(KEY), Buffer.from(ivHex, "hex"));
    assert.equal(Buffer.concat([d.update(Buffer.from(body, "hex")), d.final()]).toString(), "ya29.new-token");
  });
});

test("crypto: round trip with the bound key, wrong key throws", async () => {
  await withSettings({ cryptoSecret: KEY }, () => {
    assert.equal(decrypt(encrypt("hello é 日本")), "hello é 日本");
  });
  // Fixed iv and text, so whether the wrong key fails the padding check is the same on every run.
  const iv = Buffer.alloc(16, 7);
  const cipher = nodeCrypto.createCipheriv("aes-256-cbc", Buffer.from(KEY), iv);
  const vector = iv.toString("hex") + ":" + Buffer.concat([cipher.update("secret"), cipher.final()]).toString("hex");
  await withSettings({ cryptoSecret: "f".repeat(32) }, () => {
    assert.throws(() => decrypt(vector));
  });
});

test("ai: without AI_SERVICE_URL suggestReply throws AiUnavailable and makes no request", async (t) => {
  const create = t.mock.method(axios, "create");
  const request = t.mock.method(axios, "request");
  await withSettings({ aiServiceUrl: undefined }, async () => {
    await assert.rejects(suggestReply(input), (e: unknown) => e instanceof AiUnavailable);
  });
  assert.equal(create.mock.callCount(), 0);
  assert.equal(request.mock.callCount(), 0);
});

test("ai: the reply timeout comes from settings, not process.env", async () => {
  const fake = await startFakeAi();
  const before = process.env.AI_REPLY_TIMEOUT_MS;
  process.env.AI_REPLY_TIMEOUT_MS = "600000"; // would hang the test if it were read
  try {
    fake.hang();
    await withSettings({ aiServiceUrl: fake.url, aiReplyTimeoutMs: 60 }, async () => {
      const t0 = Date.now();
      await assert.rejects(suggestReply(input), (e: unknown) => e instanceof AiUnavailable);
      assert.ok(Date.now() - t0 < 5000, "timed out by the setting");
      assert.equal(fake.requests.length, 1);
    });
    // And the url comes from settings too: a second binding talks to a second service.
    const other = await startFakeAi();
    try {
      other.answer("hello");
      await withSettings({ aiServiceUrl: other.url }, async () => {
        assert.deepEqual(await suggestReply(input), { body: "hello" });
      });
      assert.equal(other.requests.length, 1);
    } finally {
      await other.close();
    }
  } finally {
    if (before === undefined) delete process.env.AI_REPLY_TIMEOUT_MS;
    else process.env.AI_REPLY_TIMEOUT_MS = before;
    await fake.close();
  }
});
