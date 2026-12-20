import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { suggestReply } from "../services/aiService";
import { inspect } from "node:util";
import { AiBadAnswer, AiRejected, AiUnavailable, isCanceled } from "../services/aiErrors";
import { startFakeAi, UPSTREAM_ERROR_TEXT } from "./helpers/fakeAi";
import type { FakeAi } from "./helpers/fakeAi";
import { bindRuntime, runtime } from "../module/runtime";
import { settingsFrom } from "../module/settings";

// The timeout now lives in the bound settings, not in process.env: these tests keep setting the env var as before and
// call this to re-bind the settings the way the standalone bootstrap reads them.
const bindTimeoutFromEnv = () => {
  const rt = runtime();
  const s = rt.settings;
  const next = settingsFrom({
    CRYPTO_SECRET: s.cryptoSecret,
    GOOGLE_CLIENT_ID: s.googleClientId,
    GOOGLE_CLIENT_SECRET: s.googleClientSecret,
    GOOGLE_CONNECT_REDIRECT_URI: s.googleConnectRedirectUri,
    AI_SERVICE_URL: s.aiServiceUrl,
    AI_REPLY_TIMEOUT_MS: process.env.AI_REPLY_TIMEOUT_MS,
  });
  bindRuntime({ ...rt, settings: next });
};

// The AI client against an HTTP fake of the AI service. The fake proves the request shape and the error
// mapping, nothing about what a real model does.

let fake: FakeAi;
const client = () => axios.create({ baseURL: fake.url });
const input = { email: { subject: "Lunch?", sender: "Pat <pat@x.test>", body: "Are you free Friday?" }, tone: "friendly" as const };

beforeEach(async () => {
  if (fake) await fake.close();
  fake = await startFakeAi();
});
after(async () => {
  if (fake) await fake.close();
});

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  return cond();
};

test("ai request holds only {email:{subject,sender,body},tone} on POST /ai/email/suggest-reply", async () => {
  fake.answer("Sure, Friday works.");
  // Extra properties on the input object must not travel.
  const polluted = {
    ...input,
    token: "secret-token",
    extra: { a: 1 },
    email: { ...input.email, access: "ACCESS-SECRET", messageId: "m-123", headers: { Bcc: "x" } },
  } as typeof input;
  const out = await suggestReply(polluted, { http: client() });
  assert.deepEqual(out, { body: "Sure, Friday works." });
  assert.equal(fake.requests.length, 1);
  const [r] = fake.requests;
  assert.equal(r.path, "/ai/email/suggest-reply");
  assert.deepEqual(Object.keys(r.body).sort(), ["email", "tone"]);
  assert.deepEqual(Object.keys(r.body.email).sort(), ["body", "sender", "subject"]);
  assert.deepEqual(r.body, input);
  assert.ok(!JSON.stringify(r.body).includes("ACCESS-SECRET"));
});

test("ai down: refused, timeout (timeoutMs 50 vs hang) and upstream 503 are all AiUnavailable and the message holds no upstream text", async () => {
  // refused: a port nothing listens on
  const dead = await startFakeAi();
  const deadUrl = dead.url;
  await dead.close();
  const errs: Error[] = [];
  await assert.rejects(suggestReply(input, { http: axios.create({ baseURL: deadUrl }) }), (e: Error) => {
    errs.push(e);
    return e instanceof AiUnavailable;
  });

  fake.hang();
  await assert.rejects(suggestReply(input, { http: client(), timeoutMs: 50 }), (e: Error) => {
    errs.push(e);
    return e instanceof AiUnavailable;
  });

  for (const code of [500, 503, 504]) {
    fake.status(code);
    await assert.rejects(suggestReply(input, { http: client() }), (e: Error) => {
      errs.push(e);
      return e instanceof AiUnavailable;
    });
  }
  assert.equal(errs.length, 5);
  for (const e of errs) {
    assert.equal(e.message, "The reply assistant is not available right now.");
    assert.equal((e as any).cause, undefined, "no upstream error is chained");
    assert.deepEqual(Object.getOwnPropertyNames(e).filter((n) => n !== "stack").sort(), ["message", "name"]);
    // Everything a log line or a response could print from the error: message, stack, own properties.
    const shown = [e.message, e.stack ?? "", inspect(e, { depth: 6, showHidden: true })].join("\n");
    for (const secret of [UPSTREAM_ERROR_TEXT, "Friday", "pat@x.test", "Lunch?"]) {
      assert.ok(!shown.includes(secret), `${secret} must not appear`);
    }
  }
});

test("an upstream 4xx is AiRejected and carries only the status number", async () => {
  for (const code of [400, 401, 403, 404, 413, 422]) {
    fake.status(code);
    await assert.rejects(suggestReply(input, { http: client() }), (thrown: unknown) => {
      assert.ok(thrown instanceof AiRejected);
      assert.ok(!(thrown instanceof AiUnavailable) && !(thrown instanceof AiBadAnswer));
      assert.ok(!axios.isAxiosError(thrown));
      const e: any = thrown;
      assert.equal(e.status, code);
      assert.deepEqual(Object.getOwnPropertyNames(e).filter((n) => n !== "stack").sort(), ["message", "name", "status"]);
      assert.equal(e.cause, undefined);
      assert.equal(e.config, undefined);
      assert.equal(e.response, undefined);
      assert.equal(e.request, undefined);
      const shown = [e.message, e.stack ?? "", inspect(e, { depth: 6, showHidden: true })].join("\n");
      for (const secret of [UPSTREAM_ERROR_TEXT, "Friday", "pat@x.test", "Lunch?", fake.url]) {
        assert.ok(!shown.includes(secret), `${secret} must not appear`);
      }
      return true;
    });
  }
});

test("an upstream 408 and 429 are AiUnavailable (busy or slow, not our bug), with no upstream text", async () => {
  for (const code of [408, 429]) {
    fake.status(code);
    await assert.rejects(suggestReply(input, { http: client() }), (thrown: unknown) => {
      assert.ok(thrown instanceof AiUnavailable, `${code}`);
      assert.ok(!(thrown instanceof AiRejected));
      const e = thrown as Error;
      assert.equal(e.message, "The reply assistant is not available right now.");
      const shown = [e.message, e.stack ?? "", inspect(e, { depth: 6, showHidden: true })].join("\n");
      assert.ok(!shown.includes(UPSTREAM_ERROR_TEXT) && !shown.includes("Friday"));
      return true;
    });
  }
});

test("empty model answer is AiBadAnswer", async () => {
  for (const make of [
    () => fake.answer(""),
    () => fake.answer("   \n "),
    () => fake.json({}),
    () => fake.json({ body: null }),
    () => fake.json({ body: 42 }),
    () => fake.json({ body: ["x"] }),
    () => fake.json("just a string"),
    () => fake.json(null),
    () => fake.status(502), // the AI service's own "model said nothing usable"
  ]) {
    make();
    await assert.rejects(suggestReply(input, { http: client() }), (e: Error) => e instanceof AiBadAnswer);
  }
});

test("aborting the signal aborts the upstream request", async () => {
  fake.hang();
  const ctl = new AbortController();
  const p = suggestReply(input, { http: client(), signal: ctl.signal, timeoutMs: 10_000 });
  assert.ok(await waitFor(() => fake.requests.length === 1), "the request reached the fake");
  assert.equal(fake.closedByClient, 0);
  ctl.abort();
  await assert.rejects(p, (e: unknown) => isCanceled(e) && !(e instanceof AiUnavailable));
  assert.ok(await waitFor(() => fake.closedByClient === 1), "the fake saw the client drop the request");
  assert.equal(fake.closedByClient, 1);
});

test("an already aborted signal sends nothing and is a cancel", async () => {
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(suggestReply(input, { http: client(), signal: ctl.signal }), (e: unknown) => isCanceled(e));
  assert.equal(fake.requests.length, 0);
});

test("the timeout passed to the client is 45000 by default, AI_REPLY_TIMEOUT_MS when valid, timeoutMs first", async () => {
  const seen: unknown[] = [];
  const spy = {
    post: (async (_path: string, _data: unknown, cfg: any) => {
      seen.push(cfg.timeout);
      return { data: { body: "ok" } };
    }) as any,
  };
  const before = process.env.AI_REPLY_TIMEOUT_MS;
  try {
    delete process.env.AI_REPLY_TIMEOUT_MS;
    bindTimeoutFromEnv();
    await suggestReply(input, { http: spy });
    process.env.AI_REPLY_TIMEOUT_MS = "1234";
    bindTimeoutFromEnv();
    await suggestReply(input, { http: spy });
    process.env.AI_REPLY_TIMEOUT_MS = "not a number";
    bindTimeoutFromEnv();
    await suggestReply(input, { http: spy });
    process.env.AI_REPLY_TIMEOUT_MS = "0";
    bindTimeoutFromEnv();
    await suggestReply(input, { http: spy });
    process.env.AI_REPLY_TIMEOUT_MS = "1234";
    bindTimeoutFromEnv();
    await suggestReply(input, { http: spy, timeoutMs: 77 });
  } finally {
    if (before === undefined) delete process.env.AI_REPLY_TIMEOUT_MS;
    else process.env.AI_REPLY_TIMEOUT_MS = before;
    bindTimeoutFromEnv();
  }
  assert.deepEqual(seen, [45000, 1234, 45000, 45000, 77]);
});

test("a short AI_REPLY_TIMEOUT_MS really times out against a hanging service", async () => {
  fake.hang();
  const before = process.env.AI_REPLY_TIMEOUT_MS;
  process.env.AI_REPLY_TIMEOUT_MS = "60";
  bindTimeoutFromEnv();
  try {
    await assert.rejects(suggestReply(input, { http: client() }), (e: Error) => e instanceof AiUnavailable);
  } finally {
    if (before === undefined) delete process.env.AI_REPLY_TIMEOUT_MS;
    else process.env.AI_REPLY_TIMEOUT_MS = before;
    bindTimeoutFromEnv();
  }
});
