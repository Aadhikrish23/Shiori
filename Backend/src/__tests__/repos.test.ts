import { test, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db/prisma";
import * as accountRepo from "../repositories/accountRepo";
import * as identityRepo from "../repositories/identityRepo";
import * as connectionRepo from "../repositories/connectionRepo";
import * as msgRepo from "../repositories/processedMessageRepo";
import * as labelRepo from "../repositories/labelConfigRepo";
import * as tagRepo from "../repositories/tagLibraryRepo";

// Runs against the dev database but only touches rows it creates (unique name/address/keyword
// prefixes); deleting the accounts cascades to identities, connections, messages and labels.
const run = `t${Date.now()}`;

const makeAccount = (name: string) =>
  accountRepo.create({ displayName: `${run}-${name}` });

// A Gmail connection on a fresh account.
const makeConn = async (name: string) => {
  const account = await makeAccount(name);
  const conn = await connectionRepo.createGmail(account.id, {
    address: `${run}-${name}@test.local`,
    providerAccountId: `${run}-${name}@test.local`,
    accessToken: "a",
    refreshToken: "r",
  });
  return { account, conn };
};

const emailData = (over: Partial<Parameters<typeof msgRepo.markAsProcessed>[2]> = {}) => ({
  category: "work",
  type: "update",
  action: "info",
  confidence: 0.9,
  subject: "s",
  from: "f@x.com",
  snippet: "hello",
  ...over,
});

after(async () => {
  await prisma.account.deleteMany({ where: { displayName: { startsWith: run } } });
  await prisma.$disconnect();
});

test("schedule: whitelisted fields only, nested view", async () => {
  const { conn } = await makeConn("sched");
  await connectionRepo.updateSchedule(conn.id, {
    enabled: true,
    type: "daily",
    dailyTime: "08:30",
    intervalMinutes: 1440,
    isRunning: true, // server-owned, must be ignored
    type2: "x",
  });
  const view = connectionRepo.toScheduleView((await connectionRepo.findById(conn.id))!);
  assert.equal(view.enabled, true);
  assert.equal(view.type, "daily");
  assert.equal(view.dailyTime, "08:30");
  assert.equal(view.intervalMinutes, 1440);
  assert.equal(view.isRunning, false);
  const scheduled = await connectionRepo.listScheduled();
  assert.ok(scheduled.some((x) => x.id === conn.id));
});

test("cron lock: exactly one of many concurrent claims wins", async () => {
  const { conn } = await makeConn("lock");
  const results = await Promise.all(
    Array.from({ length: 8 }, () => connectionRepo.claimCronRun(conn.id)),
  );
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await connectionRepo.findById(conn.id))!.runningType, "cron");

  await connectionRepo.resetRunLock(conn.id);
  assert.equal(await connectionRepo.claimCronRun(conn.id), true);
  await connectionRepo.finishRun(conn.id, false);
  const after = (await connectionRepo.findById(conn.id))!;
  assert.equal(after.isRunning, false);
  assert.ok(after.lastManualRunAt);
});

test("processed messages: upsert, enum fallback, filters, stats", async () => {
  const { conn } = await makeConn("mail");
  const ids = [conn.id];
  await msgRepo.markAsProcessed(conn.id, "m1", emailData());
  await msgRepo.markAsProcessed(conn.id, "m1", emailData({ category: "work2" })); // upsert, not duplicate
  await msgRepo.markAsProcessed(conn.id, "m2", emailData({ type: "garbage", action: "nonsense", category: "home" }));
  await msgRepo.markAsProcessed(conn.id, "m3", emailData({ action: "noise", category: "home" }));

  assert.equal(await msgRepo.count(ids), 3);
  assert.equal(await msgRepo.isProcessed(conn.id, "m1"), true);
  assert.equal(await msgRepo.isProcessed(conn.id, "nope"), false);

  const m2 = (await msgRepo.findByMessage(conn.id, "m2"))!;
  assert.equal(m2.type, "primary");
  assert.equal(m2.action, "info");
  assert.notEqual(m2.snippet, "hello", "snippet must be stored encrypted");

  const dash = await msgRepo.getDashboard(ids);
  assert.equal(dash.totalProcessed, 3);
  assert.equal(dash.activeLabels, 2);
  assert.deepEqual(dash.labels[0], { category: "home", count: 2 });

  const stats = await msgRepo.getStats(ids);
  assert.equal(stats.totalProcessed, 3);
  assert.equal(stats.processedToday, 3);
  assert.ok(stats.lastProcessedAt);

  const page1 = await msgRepo.list(ids, {
    page: 1, limit: 2, isImportant: false, isArchived: false,
  });
  assert.equal(page1.total, 3);
  assert.equal(page1.emails.length, 2);
  assert.equal(page1.emails[0].connection.id, conn.id);
  assert.equal(page1.emails[0].connection.address, conn.address);
  assert.equal(page1.emails[0].connection.provider, "gmail");
  const noise = await msgRepo.list(ids, {
    action: "noise", page: 1, limit: 10, isImportant: false, isArchived: false,
  });
  assert.equal(noise.total, 1);
  const home = await msgRepo.list(ids, {
    label: "home", page: 1, limit: 10, isImportant: false, isArchived: false,
  });
  assert.equal(home.total, 2);
});

test("stats merged over two connections equal the sum", async () => {
  const account = await makeAccount("merge");
  const mk = (n: string) =>
    connectionRepo.createGmail(account.id, {
      address: `${run}-${n}@test.local`,
      providerAccountId: `${run}-${n}@test.local`,
      accessToken: "a",
      refreshToken: "r",
    });
  const c1 = await mk("merge1");
  const c2 = await mk("merge2");
  await msgRepo.markAsProcessed(c1.id, "x1", emailData({ category: "home" }));
  await msgRepo.markAsProcessed(c1.id, "x2", emailData({ category: "home" }));
  await msgRepo.markAsProcessed(c2.id, "x1", emailData({ category: "home" })); // same external id, other connection
  await msgRepo.markAsProcessed(c2.id, "y1", emailData({ category: "work" }));

  const s1 = await msgRepo.getStats([c1.id]);
  const s2 = await msgRepo.getStats([c2.id]);
  const both = await msgRepo.getStats([c1.id, c2.id]);
  assert.equal(s1.totalProcessed, 2);
  assert.equal(s2.totalProcessed, 2);
  assert.equal(both.totalProcessed, s1.totalProcessed + s2.totalProcessed);
  assert.equal(both.processedToday, s1.processedToday + s2.processedToday);

  const dash = await msgRepo.getDashboard([c1.id, c2.id]);
  assert.equal(dash.totalProcessed, 4);
  assert.deepEqual(dash.labels[0], { category: "home", count: 3 });
  assert.equal(await msgRepo.count([c1.id, c2.id]), 4);

  const listed = await msgRepo.list([c1.id, c2.id], {
    page: 1, limit: 10, isImportant: false, isArchived: false,
  });
  assert.equal(listed.total, 4);
  assert.deepEqual(
    new Set(listed.emails.map((e) => e.connectionId)),
    new Set([c1.id, c2.id]),
  );
});

test("single-message updates: no-op when missing, upsert on archive, noise archiving", async () => {
  const { conn } = await makeConn("upd");
  await msgRepo.setAction(conn.id, "ghost", "noise"); // must not throw
  await msgRepo.setImportant(conn.id, "ghost", true);

  await msgRepo.saveArchived(conn.id, "a1", ["INBOX", "UNREAD"]);
  const a1 = (await msgRepo.findByMessage(conn.id, "a1"))!;
  assert.equal(a1.isArchived, true);
  assert.deepEqual(a1.originalLabels, ["INBOX", "UNREAD"]);
  await msgRepo.setUnarchived(conn.id, "a1");
  assert.equal((await msgRepo.findByMessage(conn.id, "a1"))!.isArchived, false);

  await msgRepo.markAsProcessed(conn.id, "n1", emailData({ action: "noise" }));
  await msgRepo.markAsProcessed(conn.id, "n2", emailData({ action: "noise" }));
  assert.equal((await msgRepo.findUnarchivedNoise([conn.id])).length, 2);
  await msgRepo.markNoiseArchived([conn.id]);
  assert.equal((await msgRepo.findUnarchivedNoise([conn.id])).length, 0);
});

test("data is scoped per account", async () => {
  const a = await makeConn("scopeA");
  const b = await makeConn("scopeB");
  await msgRepo.markAsProcessed(a.conn.id, "same", emailData());
  assert.equal(await msgRepo.isProcessed(b.conn.id, "same"), false);
  const l = await labelRepo.createLabel(a.account.id, `${run}-Work`, ["Boss"], "d");
  assert.equal(await labelRepo.updateLabel(b.account.id, l.id, "x", [], ""), null);
  await labelRepo.deleteLabel(b.account.id, l.id);
  assert.equal((await labelRepo.getAllLabels(a.account.id)).length, 1);
});

test("labels: lowercase, unique per account, update and delete", async () => {
  const account = await makeAccount("label");
  const kw = `${run}-Kw`;
  const l = await labelRepo.createLabel(account.id, kw, ["Alpha", "Beta"], "desc");
  assert.equal(l.name, kw.toLowerCase());
  assert.deepEqual(l.tags, ["alpha", "beta"]);
  assert.equal(l.workspaceId, account.workspaceId);

  await assert.rejects(labelRepo.createLabel(account.id, kw.toUpperCase(), [], ""), /Unique|unique/);

  const updated = await labelRepo.updateLabel(account.id, l.id, kw, ["Gamma"], "new");
  assert.deepEqual(updated!.tags, ["gamma"]);
  assert.equal(updated!.description, "new");

  await labelRepo.deleteLabel(account.id, l.id);
  assert.equal((await labelRepo.getAllLabels(account.id)).length, 0);
});

test("labels: opt-out per connection, getLabelsForConnection drops opted-out", async () => {
  const account = await makeAccount("optout");
  const mk = (n: string) =>
    connectionRepo.createGmail(account.id, {
      address: `${run}-${n}@test.local`,
      providerAccountId: `${run}-${n}@test.local`,
      accessToken: "a",
      refreshToken: "r",
    });
  const c1 = await mk("opt1");
  const c2 = await mk("opt2");
  const keep = await labelRepo.createLabel(account.id, `${run}-keep`, [], "");
  const drop = await labelRepo.createLabel(account.id, `${run}-drop`, [], "");

  assert.equal((await labelRepo.getLabelsForConnection(account.id, c1.id)).length, 2);
  assert.equal(await labelRepo.setOptOut(account.id, drop.id, c1.id, true), true);

  const forC1 = await labelRepo.getLabelsForConnection(account.id, c1.id);
  assert.deepEqual(forC1.map((x) => x.id), [keep.id]);
  const forC2 = await labelRepo.getLabelsForConnection(account.id, c2.id);
  assert.equal(forC2.length, 2, "other connection is unaffected");

  const all = await labelRepo.getAllLabels(account.id);
  assert.deepEqual(all.find((x) => x.id === drop.id)!.optedOutConnectionIds, [c1.id]);
  assert.deepEqual(all.find((x) => x.id === keep.id)!.optedOutConnectionIds, []);

  // opting back in
  await labelRepo.setOptOut(account.id, drop.id, c1.id, false);
  assert.equal((await labelRepo.getLabelsForConnection(account.id, c1.id)).length, 2);
  assert.deepEqual(
    (await labelRepo.getAllLabels(account.id)).find((x) => x.id === drop.id)!.optedOutConnectionIds,
    [],
  );

  // foreign / malformed ids are not found
  const other = await makeConn("optother");
  assert.equal(await labelRepo.setOptOut(account.id, drop.id, other.conn.id, true), false);
  assert.equal(await labelRepo.setOptOut(other.account.id, drop.id, c1.id, true), false);
  assert.equal(await labelRepo.setOptOut(account.id, "not-a-uuid", c1.id, true), false);
  assert.deepEqual(await labelRepo.getLabelsForConnection(other.account.id, c1.id), []);
});

test("malformed ids behave like not-found instead of throwing", async () => {
  const { account, conn } = await makeConn("baduuid");
  assert.equal(await connectionRepo.findById("not-a-uuid"), null);
  assert.equal(await accountRepo.findById("not-a-uuid"), null);
  assert.equal(await connectionRepo.findOwned(account.id, "not-a-uuid"), null);
  assert.equal(await connectionRepo.findOwned("not-a-uuid", conn.id), null);
  assert.equal(await labelRepo.updateLabel(account.id, "not-a-uuid", "x", [], ""), null);
  await msgRepo.setAction("not-a-uuid", "m", "noise"); // must not throw
  await msgRepo.setImportant("not-a-uuid", "m", true);
  await msgRepo.setUnarchived("not-a-uuid", "m");
  assert.equal(await msgRepo.findByMessage("not-a-uuid", "m"), null);
  assert.equal(await msgRepo.isProcessed("not-a-uuid", "m"), false);
  assert.deepEqual(await labelRepo.deleteLabel(account.id, "not-a-uuid"), { count: 0 });
  assert.match(account.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("connections: findOwned is account scoped, listByAccount lists only own", async () => {
  const a = await makeConn("ownA");
  const b = await makeConn("ownB");
  assert.equal((await connectionRepo.findOwned(a.account.id, a.conn.id))!.id, a.conn.id);
  assert.equal(await connectionRepo.findOwned(a.account.id, b.conn.id), null);
  const mine = await connectionRepo.listByAccount(a.account.id);
  assert.deepEqual(mine.map((c) => c.id), [a.conn.id]);
  assert.equal(a.conn.workspaceId, a.account.workspaceId);
  assert.equal(a.conn.status, "active");
});

test("connections: same provider account twice throws AlreadyConnected and leaves the first intact", async () => {
  const a = await makeAccount("dupA");
  const b = await makeAccount("dupB");
  const addr = `${run}-Dup@Test.Local`;
  const first = await connectionRepo.createGmail(a.id, {
    address: addr,
    providerAccountId: addr,
    accessToken: "tok-a",
    refreshToken: "ref-a",
  });
  // new rows store the lowercased email for both address and providerAccountId
  assert.equal(first.address, addr.toLowerCase());
  assert.equal(first.providerAccountId, addr.toLowerCase());

  await assert.rejects(
    connectionRepo.createGmail(b.id, {
      address: addr.toLowerCase(),
      providerAccountId: addr.toLowerCase(),
      accessToken: "tok-b",
      refreshToken: "ref-b",
    }),
    connectionRepo.AlreadyConnected,
  );
  // the same account connecting it again is also a duplicate, whatever the case
  await assert.rejects(
    connectionRepo.createGmail(a.id, {
      address: addr.toUpperCase(),
      providerAccountId: addr.toUpperCase(),
      accessToken: "tok-a2",
      refreshToken: "ref-a2",
    }),
    connectionRepo.AlreadyConnected,
  );

  const still = (await connectionRepo.findById(first.id))!;
  assert.equal(still.accountId, a.id);
  assert.equal(still.accessToken, "tok-a");
  assert.equal(still.refreshToken, "ref-a");
  assert.equal((await connectionRepo.listByAccount(b.id)).length, 0);
});

test("connections: duplicate check is case-insensitive against migrated raw-case rows", async () => {
  const a = await makeAccount("rawA");
  const b = await makeAccount("rawB");
  const raw = `${run}-RawCase@Test.Local`;
  // a migrated row keeps the raw email case
  const migrated = await prisma.connection.create({
    data: {
      workspaceId: a.workspaceId,
      accountId: a.id,
      provider: "gmail",
      address: raw,
      providerAccountId: raw,
      accessToken: "a",
      refreshToken: "r",
    },
  });
  await assert.rejects(
    connectionRepo.createGmail(b.id, {
      address: raw,
      providerAccountId: raw,
      accessToken: "a",
      refreshToken: "r",
    }),
    connectionRepo.AlreadyConnected,
  );
  const found = await connectionRepo.findByProviderAccount("gmail", raw.toLowerCase());
  assert.equal(found!.id, migrated.id);
});

test("connections: provider account match is exact, `_` and `%` are not wildcards", async () => {
  const a = await makeAccount("wildA");
  const b = await makeAccount("wildB");
  const c = await makeAccount("wildC");
  const d = await makeAccount("wildD");
  const mk = (accountId: string, local: string) =>
    connectionRepo.createGmail(accountId, {
      address: `${run}-${local}@x.com`,
      providerAccountId: `${run}-${local}@x.com`,
      accessToken: "a",
      refreshToken: "r",
    });
  await mk(a.id, "axb");
  await mk(b.id, "a_b"); // must not collide with axb
  await mk(c.id, "a%b"); // must not collide with axb or a_b
  await assert.rejects(mk(d.id, "A_B"), connectionRepo.AlreadyConnected);
  await assert.rejects(mk(d.id, "A%B"), connectionRepo.AlreadyConnected);
  assert.equal((await connectionRepo.listByAccount(d.id)).length, 0);
  assert.equal(
    (await connectionRepo.findByProviderAccount("gmail", `${run}-a_b@x.com`))!.accountId,
    b.id,
  );
  assert.equal(await connectionRepo.findByProviderAccount("gmail", `${run}-a%@x.com`), null);
});

test("connections: 8 concurrent createGmail for one address, exactly one wins", async () => {
  const accounts = await Promise.all(
    Array.from({ length: 8 }, (_, i) => makeAccount(`race${i}`)),
  );
  const addr = `${run}-race@test.local`;
  const results = await Promise.allSettled(
    accounts.map((acc) =>
      connectionRepo.createGmail(acc.id, {
        address: addr,
        providerAccountId: addr,
        accessToken: "a",
        refreshToken: "r",
      }),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  assert.equal(rejected.length, 7);
  for (const r of rejected) assert.ok(r.reason instanceof connectionRepo.AlreadyConnected);
});

test("connections: tokens, status, deleting cascades its messages", async () => {
  const { account, conn } = await makeConn("life");
  await connectionRepo.updateTokens(conn.id, "a2", "r2");
  let row = (await connectionRepo.findById(conn.id))!;
  assert.equal(row.accessToken, "a2");
  assert.equal(row.refreshToken, "r2");
  await connectionRepo.updateTokens(conn.id, "a3"); // refresh token kept when not given
  row = (await connectionRepo.findById(conn.id))!;
  assert.equal(row.accessToken, "a3");
  assert.equal(row.refreshToken, "r2");

  await connectionRepo.markNeedsReconnect(conn.id);
  assert.equal((await connectionRepo.findById(conn.id))!.status, "needs_reconnect");
  await connectionRepo.markActive(conn.id);
  assert.equal((await connectionRepo.findById(conn.id))!.status, "active");

  await connectionRepo.setCurrentJobId(conn.id, "job-1");
  assert.equal((await connectionRepo.findById(conn.id))!.currentJobId, "job-1");

  await msgRepo.markAsProcessed(conn.id, "c1", emailData());
  const lbl = await labelRepo.createLabel(account.id, `${run}-casc`, [], "");
  await labelRepo.setOptOut(account.id, lbl.id, conn.id, true);
  assert.equal(await msgRepo.count([conn.id]), 1);

  // another account cannot delete it
  const other = await makeAccount("lifeOther");
  assert.equal(await connectionRepo.remove(other.id, conn.id), false);
  assert.ok(await connectionRepo.findById(conn.id));

  assert.equal(await connectionRepo.remove(account.id, conn.id), true);
  assert.equal(await connectionRepo.findById(conn.id), null);
  assert.equal(await msgRepo.count([conn.id]), 0);
  assert.equal(await prisma.labelConnection.count({ where: { connectionId: conn.id } }), 0);
  assert.equal(await connectionRepo.remove(account.id, conn.id), false);
  assert.equal(await connectionRepo.remove(account.id, "not-a-uuid"), false);
});

test("identities: password email normalized, unique, google by sub, verified", async () => {
  const account = await makeAccount("ident");
  const email = `  ${run}-Ident@Test.Local `;
  const id = await identityRepo.createPassword(account.id, email, "scrypt$hash");
  assert.equal(id.subject, `${run}-ident@test.local`);
  assert.equal(id.workspaceId, account.workspaceId);
  assert.equal(id.emailVerifiedAt, null);

  const found = await identityRepo.findPasswordByEmail(` ${run}-IDENT@test.LOCAL`);
  assert.equal(found!.id, id.id);
  assert.equal(found!.passwordHash, "scrypt$hash");
  assert.equal((await identityRepo.findByKindSubject("password", `${run}-ident@test.local`))!.id, id.id);
  assert.equal(await identityRepo.findPasswordByEmail(`${run}-nobody@test.local`), null);

  const other = await makeAccount("identOther");
  await assert.rejects(
    identityRepo.createPassword(other.id, `${run}-IDENT@test.local`, "x"),
    /Unique|unique/,
  );

  const g = await identityRepo.createGoogle(account.id, `${run}-sub-1`, `${run}-ident@test.local`);
  assert.equal(g.kind, "google");
  assert.equal(g.subject, `${run}-sub-1`);
  assert.equal((await identityRepo.findByKindSubject("google", `${run}-sub-1`))!.id, g.id);

  await identityRepo.markVerified(id.id);
  assert.ok((await identityRepo.findPasswordByEmail(email))!.emailVerifiedAt);
});

test("verification tokens: single use, hashed at rest, expiry", async () => {
  const account = await makeAccount("tok");
  const ident = await identityRepo.createPassword(account.id, `${run}-tok@test.local`, "h");
  const raw = await identityRepo.createVerificationToken(ident.id);
  assert.ok(raw.length >= 32);

  const stored = await prisma.verificationToken.findMany({ where: { identityId: ident.id } });
  assert.equal(stored.length, 1);
  assert.notEqual(stored[0].tokenHash, raw, "raw token is never stored");
  assert.equal(stored[0].workspaceId, account.workspaceId);
  const hours = (stored[0].expiresAt.getTime() - Date.now()) / 3_600_000;
  assert.ok(hours > 23 && hours <= 24, `expires in about 24h, got ${hours}`);

  assert.equal(await identityRepo.consumeVerificationToken(raw), ident.id);
  assert.equal(await identityRepo.consumeVerificationToken(raw), null, "second use fails");
  assert.equal(await identityRepo.consumeVerificationToken("garbage"), null);

  const raw2 = await identityRepo.createVerificationToken(ident.id);
  await prisma.verificationToken.updateMany({
    where: { identityId: ident.id, usedAt: null },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  assert.equal(await identityRepo.consumeVerificationToken(raw2), null, "expired token fails");

  // concurrent consumption: exactly one wins
  const raw3 = await identityRepo.createVerificationToken(ident.id);
  const results = await Promise.all(
    Array.from({ length: 6 }, () => identityRepo.consumeVerificationToken(raw3)),
  );
  assert.equal(results.filter(Boolean).length, 1);
});

test("tag library: concurrent updates keep exact counts", async () => {
  const kw = `${run}-concurrent`;
  const { id } = await makeAccount("tags");
  await Promise.all(
    Array.from({ length: 10 }, () => tagRepo.updateTagLibrary(id, kw, ["One", "two", "ONE"])),
  );
  const lib = await prisma.tagLibrary.findFirst({
    where: { accountId: id, keyword: kw },
    include: { tags: true },
  });
  assert.equal(lib!.usageCount, 10);
  assert.equal(lib!.tags.find((t) => t.tag === "one")!.count, 10);
  assert.equal(lib!.tags.find((t) => t.tag === "two")!.count, 10);

  await tagRepo.updateTagLibrary(id, kw, ["two"]);
  assert.deepEqual((await tagRepo.getTopTags(id, kw.toUpperCase()))[0], "two");
});

test("tag suggestions belong to one account: another account's tags are never offered", async () => {
  const [a, b] = [await makeAccount("tags-a"), await makeAccount("tags-b")];
  const kw = `${run}-mine`;
    await tagRepo.updateTagLibrary(a.id, kw, ["from-a"]);
    assert.deepEqual(await tagRepo.getTopTags(a.id, kw), ["from-a"]);
    assert.deepEqual(await tagRepo.getTopTags(b.id, kw), []);
    await tagRepo.updateTagLibrary(b.id, kw, ["from-b"]);
    assert.deepEqual(await tagRepo.getTopTags(a.id, kw), ["from-a"]);
});
