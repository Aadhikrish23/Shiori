import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { suggestReply } from "../services/aiService";
import { AiBadAnswer, AiUnavailable, isCanceled } from "../services/aiErrors";
import { startFakeAi, UPSTREAM_ERROR_TEXT } from "./helpers/fakeAi";
import type { FakeAi } from "./helpers/fakeAi";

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
  const polluted = { ...input, token: "secret-token", extra: { a: 1 } } as typeof input;
  const out = await suggestReply(polluted, { http: client() });
  assert.deepEqual(out, { body: "Sure, Friday works." });
  assert.equal(fake.requests.length, 1);
  const [r] = fake.requests;
  assert.equal(r.path, "/ai/email/suggest-reply");
  assert.deepEqual(Object.keys(r.body).sort(), ["email", "tone"]);
  assert.deepEqual(Object.keys(r.body.email).sort(), ["body", "sender", "subject"]);
  assert.deepEqual(r.body, input);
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
  for (const e of errs) {
    assert.equal(e.message, "The reply assistant is not available right now.");
    assert.ok(!e.message.includes(UPSTREAM_ERROR_TEXT));
    assert.ok(!JSON.stringify(e).includes(UPSTREAM_ERROR_TEXT), "nothing upstream is kept on the error object");
    assert.ok(!JSON.stringify(e).includes("Friday"), "nor the email");
  }
});

test("upstream 422 is not AiUnavailable (rethrown as the axios error)", async () => {
  fake.status(422);
  await assert.rejects(suggestReply(input, { http: client() }), (e: any) => {
    return !(e instanceof AiUnavailable) && !(e instanceof AiBadAnswer) && axios.isAxiosError(e) && e.response?.status === 422;
  });
  fake.status(400);
  await assert.rejects(suggestReply(input, { http: client() }), (e: any) => axios.isAxiosError(e) && e.response?.status === 400);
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

test("the default timeout is AI_REPLY_TIMEOUT_MS or 45000 (a short env value times out)", async () => {
  fake.hang();
  const before = process.env.AI_REPLY_TIMEOUT_MS;
  process.env.AI_REPLY_TIMEOUT_MS = "60";
  try {
    await assert.rejects(suggestReply(input, { http: client() }), (e: Error) => e instanceof AiUnavailable);
  } finally {
    if (before === undefined) delete process.env.AI_REPLY_TIMEOUT_MS;
    else process.env.AI_REPLY_TIMEOUT_MS = before;
  }
});
