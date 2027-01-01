import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db/prisma";
import * as processedMessageRepo from "../repositories/processedMessageRepo";
import { openGoogleApp } from "../module/googleApp";
import { resolveCryptoSecret } from "../module/cryptoSecret";
import { bindRuntime, runtime } from "../module/runtime";
import type { FilesApi } from "../module/contract";
import { archiveNoiseEmails, getEmailList, getEmailOverview } from "../services/emailServices";
import { GmailProvider, ReconnectRequired } from "../services/providers";
import { cleanupAccounts, makeAccount, makeConnection, newRun } from "./helpers/fakes";
import { rebindBootstrap } from "./helpers/bootstrap";

// What happens to connected mailboxes when the uploaded Google app is replaced, removed or damaged.
const run = newRun("ga");
const accounts: string[] = [];

afterEach(() => rebindBootstrap());
after(async () => {
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

const holding = (bytes: string) => {
  const files: FilesApi = { put: async () => {}, get: async () => Buffer.from(bytes), delete: async () => {} };
  return files;
};

test("a token issued to another Google client asks for a reconnect", async () => {
  const refuse = async () => {
    throw Object.assign(new Error("unauthorized_client"), { code: 400, response: { data: { error: "unauthorized_client" } } });
  };
  const gmail: any = { users: { getProfile: refuse, messages: { list: refuse }, labels: { get: refuse, list: refuse } } };
  let flagged = 0;
  await assert.rejects(new GmailProvider(gmail, () => void flagged++).countMessages(), ReconnectRequired);
  assert.equal(flagged, 1);
});

test("with the Google app removed, totals and archive noise skip the mailbox instead of failing", async () => {
  const account = await makeAccount();
  accounts.push(account.id);
  const connection = await makeConnection(account.id, `${run}@example.com`);
  await processedMessageRepo.markAsProcessed(connection.id, "m1", {
    category: "work", type: "promotion", action: "noise", confidence: 1, subject: "s", from: "f", snippet: "x",
  });
  const bound = runtime();
  bindRuntime({ ...bound, settings: { ...bound.settings, googleClientId: undefined, googleClientSecret: undefined } });

  const overview = await getEmailOverview(account.id);
  assert.deepEqual(overview.skipped, [connection.id]);
  assert.equal(overview.totalProcessed, 1);
  assert.deepEqual(await archiveNoiseEmails(account.id), { archived: 0, skipped: 0 });
});

test("a damaged Google app file means not set up, and can be uploaded again", async () => {
  for (const bytes of ["", "{", "null", '{"clientId":1}']) {
    const settings: { googleClientId?: string; googleClientSecret?: string } = {};
    let told = 0;
    const store = await openGoogleApp(holding(bytes), settings, () => void told++);
    assert.deepEqual(store.status("anyone"), { configured: false, source: "none", canChange: true }, bytes);
    assert.equal(told, 1, bytes);
  }
});

test("a damaged secret still stops the start, naming the file", async () => {
  await assert.rejects(resolveCryptoSecret(undefined, holding("")), /keys\/crypto-secret/);
});

test("inInbox=true lists only what is still in the inbox; left out it lists everything", async () => {
  const account = await makeAccount();
  accounts.push(account.id);
  const connection = await makeConnection(account.id, `${run}-inbox@example.com`);
  const data = { category: "work", type: "promotion", action: "noise", confidence: 1, subject: "s", from: "f", snippet: "x" };
  await processedMessageRepo.markAsProcessed(connection.id, "kept", data);
  await processedMessageRepo.markAsProcessed(connection.id, "gone", data);
  await processedMessageRepo.saveArchived(connection.id, "gone", []);
  assert.equal((await getEmailList(account.id, { action: "noise" })).pagination.total, 2);
  const inbox = await getEmailList(account.id, { action: "noise", inInbox: "true" });
  assert.deepEqual(inbox.data.map((m) => m.externalId), ["kept"]);
});
