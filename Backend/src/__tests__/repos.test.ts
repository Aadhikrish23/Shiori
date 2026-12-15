import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db/prisma";
import * as profileRepo from "../repositories/profileRepo";
import * as emailRepo from "../repositories/processedEmailRepo";
import * as labelRepo from "../repositories/labelConfigRepo";
import * as tagRepo from "../repositories/tagLibraryRepo";

// Runs against the dev database but only touches rows it creates (unique emails/keywords);
// deleting the profiles cascades to their emails and labels.
const run = `t${Date.now()}`;
const makeProfile = (name: string) =>
  profileRepo.createProfile({
    email: `${run}-${name}@test.local`,
    accessToken: "a",
    refreshToken: "r",
  });

const emailData = (over: Partial<Parameters<typeof emailRepo.markAsProcessed>[2]> = {}) => ({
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
  await prisma.shioriProfile.deleteMany({ where: { email: { startsWith: run } } });
  await prisma.tagLibrary.deleteMany({ where: { keyword: { startsWith: run } } });
  await prisma.$disconnect();
});

test("schedule: whitelisted fields only, nested view", async () => {
  const p = await makeProfile("sched");
  await profileRepo.updateSchedule(p.id, {
    enabled: true,
    type: "daily",
    dailyTime: "08:30",
    intervalMinutes: 1440,
    isRunning: true, // server-owned, must be ignored
    type2: "x",
  });
  const view = profileRepo.toScheduleView((await profileRepo.findById(p.id))!);
  assert.equal(view.enabled, true);
  assert.equal(view.type, "daily");
  assert.equal(view.dailyTime, "08:30");
  assert.equal(view.intervalMinutes, 1440);
  assert.equal(view.isRunning, false);
  const scheduled = await profileRepo.listScheduled();
  assert.ok(scheduled.some((x) => x.id === p.id));
});

test("cron lock: exactly one of many concurrent claims wins", async () => {
  const p = await makeProfile("lock");
  const results = await Promise.all(
    Array.from({ length: 8 }, () => profileRepo.claimCronRun(p.id)),
  );
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await profileRepo.findById(p.id))!.runningType, "cron");

  await profileRepo.resetRunLock(p.id);
  assert.equal(await profileRepo.claimCronRun(p.id), true);
  await profileRepo.finishRun(p.id, false);
  const after = (await profileRepo.findById(p.id))!;
  assert.equal(after.isRunning, false);
  assert.ok(after.lastManualRunAt);
});

test("processed emails: upsert, enum fallback, filters, stats", async () => {
  const p = await makeProfile("mail");
  await emailRepo.markAsProcessed(p.id, "m1", emailData());
  await emailRepo.markAsProcessed(p.id, "m1", emailData({ category: "work2" })); // upsert, not duplicate
  await emailRepo.markAsProcessed(p.id, "m2", emailData({ type: "garbage", action: "nonsense", category: "home" }));
  await emailRepo.markAsProcessed(p.id, "m3", emailData({ action: "noise", category: "home" }));

  assert.equal(await emailRepo.getProcessedCount(p.id), 3);
  assert.equal(await emailRepo.isProcessed(p.id, "m1"), true);
  assert.equal(await emailRepo.isProcessed(p.id, "nope"), false);

  const m2 = (await emailRepo.findByMessage(p.id, "m2"))!;
  assert.equal(m2.type, "primary");
  assert.equal(m2.action, "info");
  assert.notEqual(m2.snippet, "hello", "snippet must be stored encrypted");

  const dash = await emailRepo.getDashboardStats(p.id);
  assert.equal(dash.totalProcessed, 3);
  assert.equal(dash.activeLabels, 2);
  assert.deepEqual(dash.labels[0], { category: "home", count: 2 });

  const stats = await emailRepo.getEmailStats(p.id);
  assert.equal(stats.totalProcessed, 3);
  assert.equal(stats.processedToday, 3);
  assert.ok(stats.lastProcessedAt);

  const page1 = await emailRepo.getProcessedEmailsWithFilters(p.id, {
    page: 1, limit: 2, isImportant: false, isArchived: false,
  });
  assert.equal(page1.total, 3);
  assert.equal(page1.emails.length, 2);
  const noise = await emailRepo.getProcessedEmailsWithFilters(p.id, {
    action: "noise", page: 1, limit: 10, isImportant: false, isArchived: false,
  });
  assert.equal(noise.total, 1);
  const home = await emailRepo.getProcessedEmailsWithFilters(p.id, {
    label: "home", page: 1, limit: 10, isImportant: false, isArchived: false,
  });
  assert.equal(home.total, 2);
});

test("single-email updates: no-op when missing, upsert on archive, noise archiving", async () => {
  const p = await makeProfile("upd");
  await emailRepo.setAction(p.id, "ghost", "noise"); // must not throw
  await emailRepo.setImportant(p.id, "ghost", true);

  await emailRepo.saveArchived(p.id, "a1", ["INBOX", "UNREAD"]);
  const a1 = (await emailRepo.findByMessage(p.id, "a1"))!;
  assert.equal(a1.isArchived, true);
  assert.deepEqual(a1.originalLabels, ["INBOX", "UNREAD"]);
  await emailRepo.setUnarchived(p.id, "a1");
  assert.equal((await emailRepo.findByMessage(p.id, "a1"))!.isArchived, false);

  await emailRepo.markAsProcessed(p.id, "n1", emailData({ action: "noise" }));
  await emailRepo.markAsProcessed(p.id, "n2", emailData({ action: "noise" }));
  assert.equal((await emailRepo.findUnarchivedNoise(p.id)).length, 2);
  await emailRepo.markNoiseArchived(p.id);
  assert.equal((await emailRepo.findUnarchivedNoise(p.id)).length, 0);
});

test("data is scoped per user", async () => {
  const a = await makeProfile("scopeA");
  const b = await makeProfile("scopeB");
  await emailRepo.markAsProcessed(a.id, "same", emailData());
  assert.equal(await emailRepo.isProcessed(b.id, "same"), false);
  const l = await labelRepo.createLabel(a.id, `${run}-Work`, ["Boss"], "d");
  assert.equal(await labelRepo.updateLabel(b.id, l.id, "x", [], ""), null);
  await labelRepo.deleteLabel(b.id, l.id);
  assert.equal((await labelRepo.getAllLabels(a.id)).length, 1);
});

test("labels: lowercase, unique per user, update and delete", async () => {
  const p = await makeProfile("label");
  const kw = `${run}-Kw`;
  const l = await labelRepo.createLabel(p.id, kw, ["Alpha", "Beta"], "desc");
  assert.equal(l.name, kw.toLowerCase());
  assert.deepEqual(l.tags, ["alpha", "beta"]);

  await assert.rejects(labelRepo.createLabel(p.id, kw.toUpperCase(), [], ""), /Unique|unique/);

  const updated = await labelRepo.updateLabel(p.id, l.id, kw, ["Gamma"], "new");
  assert.deepEqual(updated!.tags, ["gamma"]);
  assert.equal(updated!.description, "new");

  await labelRepo.deleteLabel(p.id, l.id);
  assert.equal((await labelRepo.getAllLabels(p.id)).length, 0);
});

test("malformed ids behave like not-found instead of throwing", async () => {
  const p = await makeProfile("baduuid");
  assert.equal(await profileRepo.findById("not-a-uuid"), null);
  assert.equal(await labelRepo.updateLabel(p.id, "not-a-uuid", "x", [], ""), null);
  assert.deepEqual(await labelRepo.deleteLabel(p.id, "not-a-uuid"), { count: 0 });
  assert.match(p.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("tag library: concurrent updates keep exact counts", async () => {
  const kw = `${run}-concurrent`;
  await Promise.all(
    Array.from({ length: 10 }, () => tagRepo.updateTagLibrary(kw, ["One", "two", "ONE"])),
  );
  const lib = await prisma.tagLibrary.findUnique({
    where: { keyword: kw },
    include: { tags: true },
  });
  assert.equal(lib!.usageCount, 10);
  assert.equal(lib!.tags.find((t) => t.tag === "one")!.count, 10);
  assert.equal(lib!.tags.find((t) => t.tag === "two")!.count, 10);

  await tagRepo.updateTagLibrary(kw, ["two"]);
  assert.deepEqual((await tagRepo.getTopTags(kw.toUpperCase()))[0], "two");
});
