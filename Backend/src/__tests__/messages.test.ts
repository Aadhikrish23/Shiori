import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { prisma } from "../db/prisma";
import { createApp } from "../app";
import * as connectionRepo from "../repositories/connectionRepo";
import * as msgRepo from "../repositories/processedMessageRepo";
import * as labelRepo from "../repositories/labelConfigRepo";
import { setProviderFactory } from "../services/messageService";
import { MessageNotFound, ReconnectRequired } from "../services/providers";
import type { MailProvider } from "../services/providers";
import { setLabelDescriber } from "../services/labelService";
import { setMailTransport } from "../services/mailer";
import {
  Client,
  cleanupAccounts,
  captureMail,
  listen,
  makeConnection,
  makeLabel,
  newRun,
  signIn,
} from "./helpers/fakes";

// The message and label routes on the real app and the real local Postgres, with a fake mailbox
// behind each connection (no Google call is ever made). Accounts created here are deleted afterwards.
const run = newRun("m");
const accounts: string[] = [];
const servers: Server[] = [];
let base = "";

const NOT_FOUND = { message: "Not found" };
const FOREIGN_ID = "11111111-2222-4333-8444-555555555555";

// A mailbox that remembers labels per message, so archive then unarchive can be checked end to end.
class StubProvider implements MailProvider {
  readonly provider = "gmail" as const;
  readonly capabilities = { canDraft: false };
  calls: string[] = [];
  total = 0;
  labels = new Map<string, string[]>();
  async *fetchMessages() {
    /* not used by the message routes */
  }
  async countMessages() {
    this.calls.push("count");
    return this.total;
  }
  async getMessage(externalId: string) {
    this.calls.push(`get ${externalId}`);
    return { externalId, subject: `subj ${externalId}`, from: "a@x.test", body: `body ${externalId}`, snippet: "snip" };
  }
  async ensureLabel(name: string) {
    return `L:${name}`;
  }
  async applyLabel() {}
  async removeLabel() {}
  async archive(id: string) {
    this.calls.push(`archive ${id}`);
    const before = this.labels.get(id) ?? ["INBOX"];
    this.labels.set(id, before.filter((l) => l !== "INBOX" && l !== "CATEGORY_UPDATES"));
    return before;
  }
  async unarchive(id: string, labelIds: string[]) {
    this.calls.push(`unarchive ${id} ${labelIds.join(",")}`);
    this.labels.set(id, [...labelIds]);
  }
  async star(id: string) {
    this.calls.push(`star ${id}`);
  }
  async unstar(id: string) {
    this.calls.push(`unstar ${id}`);
  }
}

const providers = new Map<string, StubProvider>();
const stubFor = (connectionId: string) => {
  let p = providers.get(connectionId);
  if (!p) providers.set(connectionId, (p = new StubProvider()));
  return p;
};
const allCalls = () => [...providers.values()].flatMap((p) => p.calls);

const ready = (async () => {
  const { app } = createApp({ legacyRoutes: false, rateLimit: false });
  const server = (await import("node:http")).createServer(app);
  servers.push(server);
  base = await listen(server);
})();

beforeEach(() => {
  captureMail();
  providers.clear();
  setLabelDescriber(async ({ name }) => `description of ${name}`);
  setProviderFactory(async (id) => {
    const conn = await connectionRepo.findById(id);
    if (!conn) throw new Error("Connection not found");
    if (conn.status === "needs_reconnect") throw new ReconnectRequired();
    return stubFor(id);
  });
});

after(async () => {
  setProviderFactory(null);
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

const data = (o: Partial<{ category: string; type: string; action: string; subject: string }> = {}) => ({
  category: "work",
  type: "primary",
  action: "info",
  confidence: 0.9,
  subject: "s",
  from: "f@x.test",
  snippet: "hello snippet",
  ...o,
});

// two connections for one account with a few processed messages each
const twoConnections = async () => {
  const s = await user();
  const a = await makeConnection(s.accountId, `${run}-a${n}@x.test`);
  const b = await makeConnection(s.accountId, `${run}-b${n}@x.test`);
  await msgRepo.markAsProcessed(a.id, "a1", data({ category: "work", subject: "A one" }));
  await msgRepo.markAsProcessed(a.id, "a2", data({ category: "home", action: "noise", subject: "A two" }));
  await msgRepo.markAsProcessed(b.id, "b1", data({ category: "work", subject: "B one" }));
  await msgRepo.markAsProcessed(b.id, "b2", data({ category: "work", action: "noise", subject: "B two" }));
  await msgRepo.markAsProcessed(b.id, "b3", data({ category: "bills", subject: "B three" }));
  return { ...s, a, b };
};

test("message and label routes need a session", async () => {
  await ready;
  const c = new Client(() => base);
  const id = FOREIGN_ID;
  for (const [m, p] of [
    ["GET", "/api/email/list"],
    ["GET", "/api/email/stats"],
    ["GET", "/api/email/dashboard"],
    ["GET", "/api/email/overview"],
    ["GET", `/api/email/${id}/m1`],
    ["POST", `/api/email/${id}/m1/mark-important`],
    ["POST", `/api/email/${id}/m1/unmark-important`],
    ["POST", `/api/email/${id}/m1/archive`],
    ["POST", `/api/email/${id}/m1/unarchive`],
    ["POST", "/api/email/archiveall"],
    ["GET", "/api/labels"],
    ["POST", "/api/labels"],
    ["PUT", `/api/labels/${id}`],
    ["DELETE", `/api/labels/${id}`],
    ["PUT", `/api/labels/${id}/connections/${id}`],
  ]) {
    assert.equal((await c.call(m, p, m === "GET" || m === "DELETE" ? undefined : {})).status, 401, `${m} ${p}`);
  }
  assert.deepEqual(allCalls(), []);
});

// ---------------------------------------------------------------- list

test("list across two connections returns both with their connection chips; snippets are decrypted", async () => {
  const { c, a, b } = await twoConnections();
  const r = await c.get("/api/email/list");
  assert.equal(r.status, 200);
  assert.equal(r.json.pagination.total, 5);
  assert.equal(r.json.pagination.page, 1);
  assert.equal(r.json.pagination.totalPages, 1);
  assert.equal(r.json.data.length, 5);
  for (const item of r.json.data) {
    assert.equal(item.snippet, "hello snippet");
    const owner = item.connectionId === a.id ? a : b;
    assert.deepEqual(item.connection, { id: owner.id, address: owner.address, provider: "gmail" });
  }
  const ofA = r.json.data.filter((i: any) => i.connectionId === a.id);
  assert.equal(ofA.length, 2);
});

test("list honours connectionIds, page and limit, and the other filters", async () => {
  const { c, a, b } = await twoConnections();
  const onlyA = await c.get(`/api/email/list?connectionIds=${a.id}`);
  assert.equal(onlyA.json.pagination.total, 2);
  assert.ok(onlyA.json.data.every((i: any) => i.connectionId === a.id));

  const both = await c.get(`/api/email/list?connectionIds=${a.id},${b.id}`);
  assert.equal(both.json.pagination.total, 5);
  const repeated = await c.get(`/api/email/list?connectionIds=${a.id}&connectionIds=${b.id}`);
  assert.equal(repeated.json.pagination.total, 5);

  const paged = await c.get(`/api/email/list?limit=2&page=3`);
  assert.equal(paged.json.data.length, 1);
  assert.deepEqual(paged.json.pagination, { total: 5, page: 3, limit: 2, totalPages: 3 });

  assert.equal((await c.get("/api/email/list?action=noise")).json.pagination.total, 2);
  assert.equal((await c.get("/api/email/list?label=work")).json.pagination.total, 3);
  assert.equal((await c.get(`/api/email/list?label=work&connectionIds=${b.id}`)).json.pagination.total, 2);
  assert.equal((await c.get("/api/email/list?isImportant=false")).json.pagination.total, 5);
});

test("list: one foreign, unknown or malformed id fails the whole request with the same 404 and no data", async () => {
  const mine = await twoConnections();
  const other = await user();
  const theirs = await makeConnection(other.accountId, `${run}-t1@x.test`);
  await msgRepo.markAsProcessed(theirs.id, "t1", data({ subject: "SECRET THEIRS" }));

  const bad = [
    `${mine.a.id},${theirs.id}`,
    theirs.id,
    FOREIGN_ID,
    `${mine.a.id},not-an-id`,
    "",
    `${mine.a.id},`,
  ];
  const results: Awaited<ReturnType<typeof mine.c.get>>[] = [];
  for (const v of bad) results.push(await mine.c.get(`/api/email/list?connectionIds=${v}`));
  for (const r of results) {
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, NOT_FOUND);
    assert.ok(!r.text.includes("SECRET"));
  }
  assert.ok(results.every((r) => r.text === results[0].text));
  // the same rule for the merged read routes
  for (const path of ["stats", "dashboard", "overview"]) {
    const r = await mine.c.get(`/api/email/${path}?connectionIds=${mine.a.id},${theirs.id}`);
    assert.equal(r.status, 404, path);
    assert.deepEqual(r.json, NOT_FOUND, path);
  }
  // the other account's mail never leaks into a default list
  const all = await mine.c.get("/api/email/list");
  assert.ok(!all.text.includes("SECRET"));
  assert.equal(all.json.pagination.total, 5);
});

test("an account with no connection gets empty lists and zero totals, not an error", async () => {
  const { c } = await user();
  assert.equal((await c.get("/api/email/list")).json.pagination.total, 0);
  assert.equal((await c.get("/api/email/stats")).json.totalProcessed, 0);
  assert.deepEqual((await c.get("/api/email/dashboard")).json.labels, []);
  assert.equal((await c.get("/api/email/overview")).json.totalEmailsFetched, 0);
  const archived = await c.post("/api/email/archiveall", {});
  assert.deepEqual(archived.json, { success: true, archived: 0, skipped: 0 });
});

// ---------------------------------------------------------------- single message and actions

test("single message and the four actions: foreign, unknown and malformed connection ids give the identical 404 and never reach a mailbox", async () => {
  const mine = await user();
  const other = await user();
  const theirs = await makeConnection(other.accountId, `${run}-s1@x.test`);
  await msgRepo.markAsProcessed(theirs.id, "t1", data({ action: "info" }));

  const ids = [theirs.id, FOREIGN_ID, "not-a-uuid", "undefined"];
  const responses: { status: number; json: unknown; text: string }[] = [];
  for (const id of ids) {
    responses.push(await mine.c.get(`/api/email/${id}/t1`));
    for (const action of ["mark-important", "unmark-important", "archive", "unarchive"]) {
      responses.push(await mine.c.post(`/api/email/${id}/t1/${action}`));
    }
  }
  for (const r of responses) {
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, NOT_FOUND);
  }
  assert.ok(responses.every((r) => r.text === responses[0].text));
  assert.deepEqual(allCalls(), [], "no mailbox was touched");

  const row = (await msgRepo.findByMessage(theirs.id, "t1"))!;
  assert.equal(row.isArchived, false);
  assert.equal(row.isImportant, false);
  assert.equal(row.action, "info");
});

test("single message: the owner gets the full message through the provider", async () => {
  const { c, a } = await twoConnections();
  const r = await c.get(`/api/email/${a.id}/a1`);
  assert.equal(r.status, 200);
  assert.equal(r.json.messageId, "a1");
  assert.equal(r.json.connectionId, a.id);
  assert.equal(r.json.subject, "subj a1");
  assert.equal(r.json.from, "a@x.test");
  assert.equal(r.json.body, "body a1");
  assert.equal(r.json.snippet, "snip");
  assert.deepEqual(stubFor(a.id).calls, ["get a1"]);
});

test("a connection that needs reconnecting answers 409 instead of failing with a 500", async () => {
  const { c, a } = await twoConnections();
  await connectionRepo.markNeedsReconnect(a.id);
  for (const r of [
    await c.get(`/api/email/${a.id}/a1`),
    await c.post(`/api/email/${a.id}/a1/archive`),
    await c.post(`/api/email/${a.id}/a1/mark-important`),
  ]) {
    assert.equal(r.status, 409);
    assert.equal(r.json.code, "needs_reconnect");
  }
  assert.equal((await msgRepo.findByMessage(a.id, "a1"))!.isArchived, false);
});

test("archive then unarchive restores the original label ids through the provider and flips the DB flags", async () => {
  const { c, a } = await twoConnections();
  const p = stubFor(a.id);
  p.labels.set("a1", ["INBOX", "CATEGORY_UPDATES", "Label_7"]);

  const archived = await c.post(`/api/email/${a.id}/a1/archive`);
  assert.deepEqual(archived.json, { success: true });
  let row = (await msgRepo.findByMessage(a.id, "a1"))!;
  assert.equal(row.isArchived, true);
  assert.equal(row.isImportant, false);
  assert.equal(row.action, "noise");
  assert.deepEqual(row.originalLabels, ["INBOX", "CATEGORY_UPDATES", "Label_7"]);
  assert.deepEqual(p.labels.get("a1"), ["Label_7"]);
  assert.deepEqual(p.calls, ["archive a1", "unstar a1"]);

  const restored = await c.post(`/api/email/${a.id}/a1/unarchive`);
  assert.deepEqual(restored.json, { success: true });
  row = (await msgRepo.findByMessage(a.id, "a1"))!;
  assert.equal(row.isArchived, false);
  assert.equal(row.action, "info");
  assert.deepEqual(p.labels.get("a1"), ["INBOX", "CATEGORY_UPDATES", "Label_7"]);
  assert.equal(p.calls[p.calls.length - 1], "unarchive a1 INBOX,CATEGORY_UPDATES,Label_7");
});

test("archiving a starred message unstars it; archive and star touch only that connection's rows", async () => {
  const { c, a, b } = await twoConnections();
  await c.post(`/api/email/${a.id}/a1/mark-important`);
  assert.equal((await msgRepo.findByMessage(a.id, "a1"))!.isImportant, true);
  await c.post(`/api/email/${a.id}/a1/archive`);
  const row = (await msgRepo.findByMessage(a.id, "a1"))!;
  assert.equal(row.isImportant, false);
  assert.equal(row.isArchived, true);
  assert.deepEqual(stubFor(b.id).calls, []);
  assert.equal((await msgRepo.findByMessage(b.id, "b1"))!.isArchived, false);
});

test("unarchive of a message that was never archived is the plain 404, not a 500", async () => {
  const { c, a } = await twoConnections();
  const r = await c.post(`/api/email/${a.id}/never-seen/unarchive`);
  assert.equal(r.status, 404);
  assert.deepEqual(r.json, NOT_FOUND);
  assert.deepEqual(stubFor(a.id).calls, []);
});

test("mark-important sets isImportant and needs_action; unmark-important sets info", async () => {
  const { c, a } = await twoConnections();
  assert.deepEqual((await c.post(`/api/email/${a.id}/a1/mark-important`)).json, { success: true });
  let row = (await msgRepo.findByMessage(a.id, "a1"))!;
  assert.equal(row.isImportant, true);
  assert.equal(row.action, "needs_action");
  assert.deepEqual(stubFor(a.id).calls, ["star a1"]);

  assert.deepEqual((await c.post(`/api/email/${a.id}/a1/unmark-important`)).json, { success: true });
  row = (await msgRepo.findByMessage(a.id, "a1"))!;
  assert.equal(row.isImportant, false);
  assert.equal(row.action, "info");
  assert.deepEqual(stubFor(a.id).calls, ["star a1", "unstar a1"]);
});

// ---------------------------------------------------------------- merged stats

test("stats, dashboard and overview merged equal the sum of the parts", async () => {
  const { c, a, b } = await twoConnections();
  stubFor(a.id).total = 10;
  stubFor(b.id).total = 4; // 3 processed -> 1 unprocessed

  const sa = await c.get(`/api/email/stats?connectionIds=${a.id}`);
  const sb = await c.get(`/api/email/stats?connectionIds=${b.id}`);
  const sAll = await c.get("/api/email/stats");
  for (const r of [sa, sb, sAll]) assert.equal(r.status, 200, r.text);
  assert.equal(sa.json.totalProcessed, 2);
  assert.equal(sb.json.totalProcessed, 3);
  assert.equal(sAll.json.totalProcessed, sa.json.totalProcessed + sb.json.totalProcessed);
  assert.equal(sAll.json.processedToday, sa.json.processedToday + sb.json.processedToday);

  const dash = await c.get("/api/email/dashboard");
  assert.equal(dash.json.totalProcessed, 5);
  assert.deepEqual(dash.json.labels[0], { category: "work", count: 3 });
  const counts = dash.json.labels.map((l: any) => l.count);
  assert.deepEqual(counts, [...counts].sort((x: number, y: number) => y - x), "sorted by count descending");
  assert.deepEqual(dash.json.labels.map((l: any) => l.category).sort(), ["bills", "home", "work"]);
  assert.equal(dash.json.activeLabels, 3);
  const dashB = await c.get(`/api/email/dashboard?connectionIds=${b.id}`);
  assert.equal(dashB.status, 200, dashB.text);
  assert.equal(dashB.json.totalProcessed, 3);
  assert.deepEqual(dashB.json.labels[0], { category: "work", count: 2 });

  const ov = await c.get("/api/email/overview");
  assert.equal(ov.status, 200);
  assert.equal(ov.json.totalEmailsFetched, 14);
  assert.equal(ov.json.totalProcessed, 5);
  assert.equal(ov.json.totalUnprocessed, 8 + 1);
  const ovB = await c.get(`/api/email/overview?connectionIds=${b.id}`);
  assert.equal(ovB.json.totalEmailsFetched, 4);
  assert.equal(ovB.json.totalUnprocessed, 1);
});

test("stats run times: lastRunAt, lastManualRunAt and lastActivityAt are the newest of the connections, lastActivityCount is the sum", async () => {
  const { c, a, b } = await twoConnections();
  const d = (s: string) => new Date(s);
  await prisma.connection.update({
    where: { id: a.id },
    data: {
      lastScheduledRunAt: d("2026-12-01T10:00:00Z"),
      lastManualRunAt: null,
      lastProcessedAt: d("2026-12-05T10:00:00Z"),
      lastProcessedCount: 7,
    },
  });
  await prisma.connection.update({
    where: { id: b.id },
    data: {
      lastScheduledRunAt: d("2026-12-03T10:00:00Z"),
      lastManualRunAt: d("2026-12-02T10:00:00Z"),
      lastProcessedAt: d("2026-12-04T10:00:00Z"),
      lastProcessedCount: 5,
    },
  });
  const r = await c.get("/api/email/stats");
  assert.equal(new Date(r.json.lastRunAt).toISOString(), "2026-12-03T10:00:00.000Z");
  assert.equal(new Date(r.json.lastManualRunAt).toISOString(), "2026-12-02T10:00:00.000Z");
  assert.equal(new Date(r.json.lastActivityAt).toISOString(), "2026-12-05T10:00:00.000Z");
  assert.equal(r.json.lastActivityCount, 12);

  const onlyA = await c.get(`/api/email/stats?connectionIds=${a.id}`);
  assert.equal(onlyA.json.lastManualRunAt, null, "nulls are ignored, not turned into dates");
  assert.equal(onlyA.json.lastActivityCount, 7);
});

test("overview skips a needs_reconnect connection (its total counts as 0) instead of failing", async () => {
  const { c, a, b } = await twoConnections();
  stubFor(a.id).total = 10;
  stubFor(b.id).total = 6;
  await connectionRepo.markNeedsReconnect(a.id);

  const r = await c.get("/api/email/overview");
  assert.equal(r.status, 200);
  assert.equal(r.json.totalEmailsFetched, 6);
  assert.equal(r.json.totalUnprocessed, 3);
  assert.deepEqual(r.json.skipped, [a.id]);
  assert.deepEqual(stubFor(a.id).calls, [], "the broken mailbox was not called");

  // a token revoked while counting is skipped the same way
  await connectionRepo.markActive(a.id);
  stubFor(a.id).countMessages = async () => {
    throw new ReconnectRequired();
  };
  const again = await c.get("/api/email/overview");
  assert.equal(again.status, 200);
  assert.equal(again.json.totalEmailsFetched, 6);
  assert.deepEqual(again.json.skipped, [a.id]);
});

test("a negative difference (more processed than the mailbox reports) counts as 0 per connection", async () => {
  const { c, a, b } = await twoConnections();
  stubFor(a.id).total = 1; // 2 processed
  stubFor(b.id).total = 10; // 3 processed -> 7
  const r = await c.get("/api/email/overview");
  assert.equal(r.json.totalUnprocessed, 7);
});

// ---------------------------------------------------------------- archiveall

test("archiveall archives only noise of the caller's connections and leaves another account's noise alone", async () => {
  const mine = await twoConnections();
  const other = await user();
  const theirs = await makeConnection(other.accountId, `${run}-z1@x.test`);
  await msgRepo.markAsProcessed(theirs.id, "z1", data({ action: "noise" }));

  const r = await mine.c.post("/api/email/archiveall", {});
  assert.deepEqual(r.json, { success: true, archived: 2, skipped: 0 });
  assert.equal((await msgRepo.findByMessage(mine.a.id, "a2"))!.isArchived, true);
  assert.equal((await msgRepo.findByMessage(mine.b.id, "b2"))!.isArchived, true);
  assert.equal((await msgRepo.findByMessage(mine.a.id, "a1"))!.isArchived, false, "non-noise is kept");
  assert.equal((await msgRepo.findByMessage(theirs.id, "z1"))!.isArchived, false);
  assert.deepEqual(stubFor(theirs.id).calls, []);
  assert.ok(stubFor(mine.a.id).calls.includes("archive a2"));
  assert.ok(stubFor(mine.b.id).calls.includes("archive b2"));

  // nothing left to do the second time
  assert.deepEqual((await mine.c.post("/api/email/archiveall", {})).json, { success: true, archived: 0, skipped: 0 });
});

test("archiveall with connectionIds limits it; a foreign id is the same 404 and archives nothing; needs_reconnect is skipped", async () => {
  const mine = await twoConnections();
  const other = await user();
  const theirs = await makeConnection(other.accountId, `${run}-z2@x.test`);
  await msgRepo.markAsProcessed(theirs.id, "z2", data({ action: "noise" }));

  for (const ids of [[mine.a.id, theirs.id], [FOREIGN_ID], ["x"]]) {
    const r = await mine.c.post("/api/email/archiveall", { connectionIds: ids });
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, NOT_FOUND);
  }
  assert.equal((await mine.c.post("/api/email/archiveall", { connectionIds: "a" })).status, 404);
  assert.deepEqual(allCalls(), []);
  assert.equal((await msgRepo.findByMessage(mine.a.id, "a2"))!.isArchived, false);

  const onlyA = await mine.c.post("/api/email/archiveall", { connectionIds: [mine.a.id] });
  assert.deepEqual(onlyA.json, { success: true, archived: 1, skipped: 0 });
  assert.equal((await msgRepo.findByMessage(mine.b.id, "b2"))!.isArchived, false);

  await connectionRepo.markNeedsReconnect(mine.b.id);
  const rest = await mine.c.post("/api/email/archiveall", {});
  assert.deepEqual(rest.json, { success: true, archived: 0, skipped: 0 });
  assert.equal((await msgRepo.findByMessage(mine.b.id, "b2"))!.isArchived, false, "left alone, still noise");
});

// ---------------------------------------------------------------- labels

test("GET /labels lists the account's labels with optedOutConnectionIds", async () => {
  const { c, accountId, a, b } = await twoConnections();
  const label = await makeLabel(accountId, `${run}-l1`);
  assert.deepEqual((await c.get("/api/labels")).json.map((l: any) => l.optedOutConnectionIds), [[]]);
  assert.equal(await labelRepo.setOptOut(accountId, label.id, b.id, true), true);
  const r = await c.get("/api/labels");
  assert.equal(r.status, 200);
  assert.equal(r.json[0].id, label.id);
  assert.deepEqual(r.json[0].optedOutConnectionIds, [b.id]);
  assert.ok(!r.json[0].optedOutConnectionIds.includes(a.id));
});

test("opt-out toggle hides a label from one connection only, and switching back restores it", async () => {
  const { c, accountId, a, b } = await twoConnections();
  const label = await makeLabel(accountId, `${run}-l2`);

  const off = await c.put(`/api/labels/${label.id}/connections/${a.id}`, { optedOut: true });
  assert.equal(off.status, 200);
  assert.deepEqual(off.json, { labelId: label.id, connectionId: a.id, optedOut: true });
  assert.deepEqual((await labelRepo.getLabelsForConnection(accountId, a.id)).map((l) => l.id), []);
  assert.deepEqual((await labelRepo.getLabelsForConnection(accountId, b.id)).map((l) => l.id), [label.id]);
  assert.deepEqual((await c.get("/api/labels")).json[0].optedOutConnectionIds, [a.id]);

  const on = await c.put(`/api/labels/${label.id}/connections/${a.id}`, { optedOut: false });
  assert.equal(on.status, 200);
  assert.deepEqual((await labelRepo.getLabelsForConnection(accountId, a.id)).map((l) => l.id), [label.id]);
  assert.deepEqual((await c.get("/api/labels")).json[0].optedOutConnectionIds, []);
});

test("opt-out: a foreign label, a foreign connection or malformed ids give the identical 404 and change nothing", async () => {
  const mine = await twoConnections();
  const other = await user();
  const theirConn = await makeConnection(other.accountId, `${run}-o1@x.test`);
  const theirLabel = await makeLabel(other.accountId, `${run}-l3`);
  const myLabel = await makeLabel(mine.accountId, `${run}-l4`);

  const attempts = [
    [theirLabel.id, mine.a.id],
    [myLabel.id, theirConn.id],
    [theirLabel.id, theirConn.id],
    [FOREIGN_ID, mine.a.id],
    [myLabel.id, FOREIGN_ID],
    ["nope", mine.a.id],
    [myLabel.id, "nope"],
  ];
  const results: Awaited<ReturnType<typeof mine.c.put>>[] = [];
  for (const [l, cn] of attempts) results.push(await mine.c.put(`/api/labels/${l}/connections/${cn}`, { optedOut: true }));
  for (const r of results) {
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, NOT_FOUND);
  }
  assert.ok(results.every((r) => r.text === results[0].text));
  assert.equal(await prisma.labelConnection.count({ where: { labelId: { in: [theirLabel.id, myLabel.id] } } }), 0);
});

test("opt-out: the body must carry a boolean optedOut", async () => {
  const { c, accountId, a } = await twoConnections();
  const label = await makeLabel(accountId, `${run}-l5`);
  for (const body of [{}, { optedOut: "true" }, { optedOut: 1 }, { optedOut: null }]) {
    const r = await c.put(`/api/labels/${label.id}/connections/${a.id}`, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(typeof r.json.message, "string");
  }
  assert.equal(await prisma.labelConnection.count({ where: { labelId: label.id } }), 0);
});

test("labels stay account scoped: another account cannot update or delete my label", async () => {
  const mine = await user();
  const other = await user();
  const label = await makeLabel(mine.accountId, `${run}-l6`);
  const upd = await other.c.put(`/api/labels/${label.id}`, { name: "x", tags: ["y"] });
  assert.equal(upd.status, 404);
  assert.deepEqual(upd.json, NOT_FOUND);
  const del = await other.c.delete(`/api/labels/${label.id}`);
  assert.equal(del.status, 404);
  assert.deepEqual(del.json, NOT_FOUND);
  assert.ok(await prisma.label.findUnique({ where: { id: label.id } }));
  assert.equal((await other.c.get("/api/labels")).json.length, 0);
});

test("labels: create, update and delete work for the owner; update answers 404 without calling the AI for a foreign label", async () => {
  const mine = await user();
  const other = await user();
  let described = 0;
  setLabelDescriber(async ({ name }) => {
    described++;
    return `about ${name}`;
  });
  const created = await mine.c.post("/api/labels", { name: `${run}-Work`, tags: ["Boss"] });
  assert.equal(created.status, 200);
  assert.equal(created.json.name, `${run}-work`);
  assert.equal(created.json.description, `about ${run}-Work`);
  assert.equal(described, 1);

  assert.equal((await other.c.put(`/api/labels/${created.json.id}`, { name: "x", tags: ["y"] })).status, 404);
  assert.equal(described, 1, "no AI call for a foreign label");

  const updated = await mine.c.put(`/api/labels/${created.json.id}`, { name: `${run}-Home`, tags: ["Pets"] });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.name, `${run}-home`);
  assert.deepEqual(updated.json.tags, ["pets"]);

  assert.deepEqual((await mine.c.delete(`/api/labels/${created.json.id}`)).json, { success: true });
  assert.equal((await mine.c.get("/api/labels")).json.length, 0);
});

test("labels: a duplicate name is a 409 on create and on update (case does not matter); other accounts may reuse it", async () => {
  const mine = await user();
  const other = await user();
  setLabelDescriber(async ({ name }) => `about ${name}`);
  const work = await mine.c.post("/api/labels", { name: `${run}-Dup`, tags: ["a"] });
  assert.equal(work.status, 200);

  const CONFLICT = { message: "A label with that name already exists" };
  const same = await mine.c.post("/api/labels", { name: `${run}-DUP`, tags: ["b"] });
  assert.equal(same.status, 409);
  assert.deepEqual(same.json, CONFLICT);

  const home = await mine.c.post("/api/labels", { name: `${run}-Home2`, tags: ["c"] });
  assert.equal(home.status, 200);
  const clash = await mine.c.put(`/api/labels/${home.json.id}`, { name: `${run}-dup`, tags: ["c"] });
  assert.equal(clash.status, 409);
  assert.deepEqual(clash.json, CONFLICT);
  // renaming a label to its own name (any case) is not a clash
  assert.equal((await mine.c.put(`/api/labels/${home.json.id}`, { name: `${run}-HOME2`, tags: ["d"] })).status, 200);

  assert.equal((await other.c.post("/api/labels", { name: `${run}-Dup`, tags: ["a"] })).status, 200);
  assert.equal((await mine.c.get("/api/labels")).json.length, 2);
});

test("label routes do not print the account id or the labels", async () => {
  const { c, accountId } = await twoConnections();
  await makeLabel(accountId, `${run}-l7`);
  const seen: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => void seen.push(args.map(String).join(" "));
  try {
    await c.get("/api/labels");
  } finally {
    console.log = original;
  }
  assert.deepEqual(seen, []);
});

// ---------------------------------------------------------------- review fixes

test("delete label: foreign, unknown and malformed ids are the identical 404; a real delete still succeeds", async () => {
  const mine = await user();
  const other = await user();
  const theirs = await makeLabel(other.accountId, `${run}-d1`);
  const own = await makeLabel(mine.accountId, `${run}-d2`);

  const results: Awaited<ReturnType<typeof mine.c.delete>>[] = [];
  for (const id of [theirs.id, FOREIGN_ID, "not-a-uuid"]) results.push(await mine.c.delete(`/api/labels/${id}`));
  for (const r of results) {
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, NOT_FOUND);
  }
  assert.ok(results.every((r) => r.text === results[0].text));
  assert.ok(await prisma.label.findUnique({ where: { id: theirs.id } }));

  assert.deepEqual((await mine.c.delete(`/api/labels/${own.id}`)).json, { success: true });
  assert.equal(await prisma.label.findUnique({ where: { id: own.id } }), null);
  assert.equal((await mine.c.delete(`/api/labels/${own.id}`)).status, 404, "second delete");
});

test("list: a huge page number is an empty page, not a 500; limit is clamped", async () => {
  const { c } = await twoConnections();
  const r = await c.get("/api/email/list?page=999999999999999999&limit=50");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.data, []);
  assert.equal(r.json.pagination.page, 10000);
  assert.equal(r.json.pagination.total, 5);
  const odd = await c.get("/api/email/list?page=-4&limit=100000");
  assert.equal(odd.json.pagination.page, 1);
  assert.equal(odd.json.pagination.limit, 50);
});

test("list: an unknown type or action is a 400, a known one filters", async () => {
  const { c, a, b } = await twoConnections();
  await msgRepo.markAsProcessed(a.id, "a9", data({ type: "alert", subject: "An alert" }));
  for (const q of ["type=bogus", "action=nope", "type=primary,alert", "type=ALERT"]) {
    const r = await c.get(`/api/email/list?${q}`);
    assert.equal(r.status, 400, q);
    assert.equal(typeof r.json.message, "string");
  }
  assert.equal((await c.get("/api/email/list?type=bogus&type=alert")).status, 400, "repeated value");
  const alerts = await c.get("/api/email/list?type=alert");
  assert.equal(alerts.status, 200);
  assert.equal(alerts.json.pagination.total, 1);
  assert.equal(alerts.json.data[0].subject, "An alert");
  assert.equal((await c.get("/api/email/list?type=")).json.pagination.total, 6, "empty value means no filter");
  assert.equal((await c.get(`/api/email/list?action=noise&connectionIds=${b.id}`)).json.pagination.total, 1);
});

test("list: isArchived=true and isImportant=true show only those; the flags are exact", async () => {
  const { c, a, b } = await twoConnections();
  await c.post(`/api/email/${a.id}/a1/archive`);
  await c.post(`/api/email/${b.id}/b1/mark-important`);

  const archived = await c.get("/api/email/list?isArchived=true");
  assert.deepEqual(archived.json.data.map((i: any) => i.externalId), ["a1"]);
  assert.equal(archived.json.data[0].isArchived, true);
  const important = await c.get("/api/email/list?isImportant=true");
  assert.deepEqual(important.json.data.map((i: any) => i.externalId), ["b1"]);
  assert.equal(important.json.data[0].isImportant, true);
  // "false" and anything else but "true" is no filter
  assert.equal((await c.get("/api/email/list?isArchived=false")).json.pagination.total, 5);
  assert.equal((await c.get(`/api/email/list?isImportant=true&connectionIds=${a.id}`)).json.pagination.total, 0);
});

test("list items have an explicit shape: no workspaceId, no originalLabels", async () => {
  const { c, a } = await twoConnections();
  await c.post(`/api/email/${a.id}/a1/archive`); // fills originalLabels on the row
  const r = await c.get(`/api/email/list?connectionIds=${a.id}`);
  assert.equal(r.status, 200);
  for (const item of r.json.data) {
    assert.deepEqual(Object.keys(item).sort(), [
      "action", "category", "confidence", "connection", "connectionId", "externalId", "from", "id",
      "isArchived", "isImportant", "messageId", "processedAt", "receivedAt", "snippet", "subject", "type",
    ]);
    assert.equal(item.messageId, item.externalId);
  }
  assert.ok(!r.text.includes("workspaceId"));
  assert.ok(!r.text.includes("originalLabels"));
});

test("create and update validate name and tags before any AI call", async () => {
  const { c, accountId } = await user().then(async (s) => ({ c: s.c, accountId: s.accountId }));
  let described = 0;
  setLabelDescriber(async () => {
    described++;
    return "d";
  });
  const label = await makeLabel(accountId, `${run}-v1`);
  const long = (n: number) => "x".repeat(n);
  const bad: unknown[] = [
    {},
    { name: "", tags: ["a"] },
    { name: "   ", tags: ["a"] },
    { name: 5, tags: ["a"] },
    { name: long(61), tags: ["a"] },
    { name: "ok" },
    { name: "ok", tags: "a" },
    { name: "ok", tags: [""] },
    { name: "ok", tags: [5] },
    { name: "ok", tags: [long(41)] },
    { name: "ok", tags: Array.from({ length: 31 }, (_, i) => `t${i}`) },
  ];
  for (const body of bad) {
    const post = await c.post("/api/labels", body);
    assert.equal(post.status, 400, JSON.stringify(body));
    assert.equal(typeof post.json.message, "string");
    const put = await c.put(`/api/labels/${label.id}`, body);
    assert.equal(put.status, 400, JSON.stringify(body));
  }
  assert.equal(described, 0, "the AI was never called");
  assert.equal((await c.get("/api/labels")).json.length, 1, "nothing was created");

  const edge = await c.post("/api/labels", {
    name: long(60),
    tags: Array.from({ length: 30 }, () => long(40)),
  });
  assert.equal(edge.status, 200);
  assert.equal(described, 1);
});

test("archiveall: a message gone at the provider is skipped but marked archived; the run goes on", async () => {
  const { c, a, b } = await twoConnections();
  await msgRepo.markAsProcessed(a.id, "a3", data({ action: "noise" }));
  const pa = stubFor(a.id);
  const realArchive = pa.archive.bind(pa);
  pa.archive = async (id: string) => {
    if (id === "a2") throw new MessageNotFound();
    return realArchive(id);
  };

  const r = await c.post("/api/email/archiveall", {});
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { success: true, archived: 2, skipped: 1 }); // a3 and b2 archived, a2 gone
  for (const [conn, id] of [[a.id, "a2"], [a.id, "a3"], [b.id, "b2"]] as const) {
    assert.equal((await msgRepo.findByMessage(conn, id))!.isArchived, true, id);
  }
  assert.deepEqual((await c.post("/api/email/archiveall", {})).json, { success: true, archived: 0, skipped: 0 });
});

test("archiveall: a revoked grant skips only that connection", async () => {
  const { c, a, b } = await twoConnections();
  stubFor(a.id).archive = async () => {
    throw new ReconnectRequired();
  };
  const r = await c.post("/api/email/archiveall", {});
  assert.deepEqual(r.json, { success: true, archived: 1, skipped: 0 });
  assert.equal((await msgRepo.findByMessage(a.id, "a2"))!.isArchived, false);
  assert.equal((await msgRepo.findByMessage(b.id, "b2"))!.isArchived, true);
});

test("a single archive of a message that is gone at the provider is the plain 404 and leaves the row alone", async () => {
  const { c, a } = await twoConnections();
  stubFor(a.id).archive = async () => {
    throw new MessageNotFound();
  };
  const r = await c.post(`/api/email/${a.id}/a1/archive`);
  assert.equal(r.status, 404);
  assert.deepEqual(r.json, NOT_FOUND);
  assert.equal((await msgRepo.findByMessage(a.id, "a1"))!.isArchived, false);
});

test("an action under connection B with a message id of connection A leaves A's row untouched", async () => {
  const { c, a, b } = await twoConnections(); // a1 belongs to a; b has no a1
  const other = await user();
  const theirs = await makeConnection(other.accountId, `${run}-x1@x.test`);
  const snapshot = async () => JSON.stringify(await msgRepo.findByMessage(a.id, "a1"));
  const before = await snapshot();

  for (const action of ["mark-important", "unmark-important", "archive"]) {
    assert.equal((await c.post(`/api/email/${b.id}/a1/${action}`)).status, 200, action);
    assert.equal(await snapshot(), before, `${action} under the other connection`);
    // a foreign connection never gets that far
    assert.equal((await c.post(`/api/email/${theirs.id}/a1/${action}`)).status, 404, action);
    assert.equal(await snapshot(), before);
  }
  // the archive above made a record under b only; unarchiving it restores that one, never a's
  assert.equal((await c.post(`/api/email/${b.id}/a1/unarchive`)).status, 200);
  assert.equal(await snapshot(), before);
  assert.equal((await msgRepo.findByMessage(b.id, "a1"))!.isArchived, false);
  assert.equal((await msgRepo.findByMessage(theirs.id, "a1")), null);
});
