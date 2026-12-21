import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { prisma } from "../db/prisma";
import { createApp } from "../app";
import { setLabelDescriber } from "../services/labelService";
import { setMailTransport } from "../services/mailer";
import { AiUnavailable } from "../services/aiErrors";
import { bindRuntime, runtime } from "../module/runtime";
import { captureMail, cleanupAccounts, listen, makeLabel, newRun, signIn } from "./helpers/fakes";
import { startFakeAi } from "./helpers/fakeAi";

// Creating or editing a label asks the AI service for its description. With the service off (no URL), down or answering
// 5xx, the routes answer 503 { message, code: "ai_unavailable" } and write nothing: not the generic 500.
const run = newRun("lai");
const accounts: string[] = [];
const servers: Server[] = [];
let base = "";

const BODY = { message: "The label assistant is not available right now.", code: "ai_unavailable" };

const ready = (async () => {
  const { app } = createApp({ legacyRoutes: false, rateLimit: false });
  const server = (await import("node:http")).createServer(app);
  servers.push(server);
  base = await listen(server);
})();

beforeEach(() => {
  captureMail();
});

after(async () => {
  setLabelDescriber(null);
  setMailTransport(null);
  for (const s of servers) s.close();
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

let n = 0;
const user = async () => {
  await ready;
  const s = await signIn(() => base, `${run}-${n++}@test.local`);
  accounts.push(s.accountId);
  return s;
};

// Runs `fn` with the bound settings changed, and puts the original binding back.
const withSettings = async (over: { aiServiceUrl?: string }, fn: () => Promise<void>) => {
  const original = runtime();
  bindRuntime({ ...original, settings: { ...original.settings, ...over } });
  try {
    await fn();
  } finally {
    bindRuntime(original);
  }
};

const labelCount = (accountId: string) => prisma.label.count({ where: { accountId } });

test("labels: create with the AI unavailable answers 503 ai_unavailable and writes nothing", async () => {
  const { c, accountId } = await user();
  setLabelDescriber(async () => {
    throw new AiUnavailable();
  });
  const r = await c.post("/api/labels", { name: `${run}-Work`, tags: ["boss"] });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, BODY);
  assert.equal(await labelCount(accountId), 0);
});

test("labels: update with the AI unavailable answers 503 ai_unavailable and leaves the label as it was", async () => {
  const { c, accountId } = await user();
  const label = await makeLabel(accountId, `${run}-keep`);
  const before = await prisma.label.findUniqueOrThrow({ where: { id: label.id } });
  setLabelDescriber(async () => {
    throw new AiUnavailable();
  });
  const r = await c.put(`/api/labels/${label.id}`, { name: `${run}-renamed`, tags: ["x"] });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, BODY);
  assert.deepEqual(await prisma.label.findUniqueOrThrow({ where: { id: label.id } }), before);
});

test("labels: a foreign label is still 404 (before the AI is asked) and bad input is still 400, with the AI off", async () => {
  const mine = await user();
  const other = await user();
  const label = await makeLabel(mine.accountId, `${run}-own`);
  setLabelDescriber(async () => {
    throw new AiUnavailable();
  });
  assert.equal((await other.c.put(`/api/labels/${label.id}`, { name: "x", tags: ["y"] })).status, 404);
  assert.equal((await mine.c.post("/api/labels", { name: "", tags: ["a"] })).status, 400);
});

test("labels: with the real AI client, no AI_SERVICE_URL and a 5xx from the service both give 503 ai_unavailable", async () => {
  const { c, accountId } = await user();
  setLabelDescriber(null);
  await withSettings({ aiServiceUrl: undefined }, async () => {
    const r = await c.post("/api/labels", { name: `${run}-NoUrl`, tags: ["a"] });
    assert.equal(r.status, 503);
    assert.deepEqual(r.json, BODY);
  });
  const fake = await startFakeAi();
  try {
    fake.status(500);
    await withSettings({ aiServiceUrl: fake.url }, async () => {
      const r = await c.post("/api/labels", { name: `${run}-Down`, tags: ["a"] });
      assert.equal(r.status, 503);
      assert.deepEqual(r.json, BODY);
      assert.ok(!JSON.stringify(r.json).includes("UPSTREAM"), "nothing the service said travels on");
    });
    assert.equal(fake.requests.length, 1);
  } finally {
    await fake.close();
  }
  assert.equal(await labelCount(accountId), 0);
});
