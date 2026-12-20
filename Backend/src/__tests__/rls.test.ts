import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../module/db";
import * as connectionRepo from "../repositories/connectionRepo";
import * as msgRepo from "../repositories/processedMessageRepo";
import * as tagRepo from "../repositories/tagLibraryRepo";
import { createScratch, failInCiWithoutRls, rlsAvailable, rlsSkipReason, migrationNames, type Scratch } from "./helpers/rls";

// Row-level security as the Hina host sets it up: a scratch schema, a restricted role and a pool that sets the
// workspace on every checkout. Needs SHIORI_RLS_ADMIN_URL (a Postgres superuser URL); skipped without it.
// Never point it at Prisma dev (PGlite has no roles). Each run creates its own schema and role and drops both.
const skip = rlsAvailable() ? false : rlsSkipReason;
if (skip) console.log(`# rls tests skipped: ${skip}`);
failInCiWithoutRls("rls");

const WS_A = randomUUID();
const WS_B = randomUUID();

let s: Scratch;
const t = (name: string) => `"${s.schema}"."${name}"`;

interface Seed {
  workspaceId: string;
  accountId: string;
  connectionId: string;
  address: string;
}

// Seeded as the superuser (row-level security does not apply to it).
async function seed(workspaceId: string, name: string, address = `${name}@rls.test`): Promise<Seed> {
  const accountId = randomUUID();
  const connectionId = randomUUID();
  await s.admin.query(`insert into ${t("accounts")} (id, workspace_id, display_name) values ($1, $2, $3)`, [accountId, workspaceId, name]);
  await s.admin.query(
    `insert into ${t("connections")} (id, workspace_id, account_id, provider, address, provider_account_id, access_token, refresh_token)
     values ($1, $2, $3, 'gmail', $4, $4, 'a', 'r')`,
    [connectionId, workspaceId, accountId, address],
  );
  await s.admin.query(
    `insert into ${t("processed_messages")} (id, workspace_id, connection_id, external_id, subject, original_labels)
     values ($1, $2, $3, 'm1', $4, '{}')`,
    [randomUUID(), workspaceId, connectionId, `subject of ${name}`],
  );
  await s.admin.query(
    `insert into ${t("labels")} (id, workspace_id, account_id, name, tags, description) values ($1, $2, $3, $4, '{}', '')`,
    [randomUUID(), workspaceId, accountId, `label-${name}`],
  );
  await s.admin.query(
    `insert into ${t("reply_drafts")} (id, workspace_id, connection_id, external_id, provider_draft_id, updated_at)
     values ($1, $2, $3, 'm1', $4, now())`,
    [randomUUID(), workspaceId, connectionId, `draft-${name}`],
  );
  return { workspaceId, accountId, connectionId, address };
}

const count = async (table: string, where = "true") =>
  (await s.admin.query<{ n: number }>(`select count(*)::int as n from ${t(table)} where ${where}`)).rows[0].n;

before(async () => {
  if (skip) return;
  s = await createScratch();
});
after(async () => {
  if (s) await s.dispose();
});

test("rls: a workspace sees only its own accounts, connections, messages, labels, reply drafts", { skip }, async () => {
  const a = await seed(WS_A, "alpha");
  const b = await seed(WS_B, "beta");
  for (const [mine, theirs] of [
    [a, b],
    [b, a],
  ] as const) {
    await s.as(mine.workspaceId, async () => {
      const accounts = await prisma.account.findMany();
      const connections = await prisma.connection.findMany();
      const messages = await prisma.processedMessage.findMany();
      const labels = await prisma.label.findMany();
      const drafts = await prisma.replyDraft.findMany();
      assert.deepEqual(accounts.map((r) => r.id), [mine.accountId]);
      assert.deepEqual(connections.map((r) => r.id), [mine.connectionId]);
      assert.deepEqual(messages.map((r) => r.connectionId), [mine.connectionId]);
      assert.deepEqual(labels.map((r) => r.accountId), [mine.accountId]);
      assert.deepEqual(drafts.map((r) => r.connectionId), [mine.connectionId]);
      // A direct lookup of the other workspace's rows finds nothing either.
      assert.equal(await prisma.account.findUnique({ where: { id: theirs.accountId } }), null);
      assert.equal(await connectionRepo.findById(theirs.connectionId), null);
    });
  }
});

test("rls: the same Gmail address connects in two workspaces", { skip }, async () => {
  const a = await seed(WS_A, "same-a");
  const b = await seed(WS_B, "same-b");
  const address = `shared-${randomUUID()}@rls.test`;
  const tokens = { address, providerAccountId: address, accessToken: "a", refreshToken: "r" };

  const inA = await s.as(WS_A, () => connectionRepo.createGmail(a.accountId, tokens));
  const inB = await s.as(WS_B, () => connectionRepo.createGmail(b.accountId, tokens));
  assert.notEqual(inA.id, inB.id);
  assert.equal(inA.workspaceId, WS_A);
  assert.equal(inB.workspaceId, WS_B);

  const seenByA = await s.as(WS_A, () => connectionRepo.findByProviderAccount("gmail", address));
  const seenByB = await s.as(WS_B, () => connectionRepo.findByProviderAccount("gmail", address));
  assert.equal(seenByA?.id, inA.id);
  assert.equal(seenByB?.id, inB.id);
  assert.equal(await count("connections", `provider_account_id = '${address}'`), 2);
});

test("rls: one workspace cannot connect the same address twice", { skip }, async () => {
  const a = await seed(WS_A, "twice-1");
  const a2 = await seed(WS_A, "twice-2");
  const address = `twice-${randomUUID()}@rls.test`;
  const tokens = { address, providerAccountId: address, accessToken: "a", refreshToken: "r" };

  await s.as(WS_A, () => connectionRepo.createGmail(a.accountId, tokens));
  // Another account of the same workspace, and the same account again: both are duplicates.
  await assert.rejects(s.as(WS_A, () => connectionRepo.createGmail(a2.accountId, tokens)), connectionRepo.AlreadyConnected);
  await assert.rejects(s.as(WS_A, () => connectionRepo.createGmail(a.accountId, tokens)), connectionRepo.AlreadyConnected);

  // The database itself refuses a direct duplicate insert (the lookup is not the only guard).
  await assert.rejects(
    s.admin.query(
      `insert into ${t("connections")} (id, workspace_id, account_id, provider, address, provider_account_id, access_token, refresh_token)
       values ($1, $2, $3, 'gmail', $4, $4, 'a', 'r')`,
      [randomUUID(), WS_A, a.accountId, address],
    ),
    (e: { code?: string }) => e.code === "23505",
  );
  assert.equal(await count("connections", `provider_account_id = '${address}'`), 1);
});

test("rls: two hundred concurrent findUnique calls for A's and B's rows each get their own row", { skip }, async () => {
  const a = await seed(WS_A, "conc-a");
  const b = await seed(WS_B, "conc-b");
  // Both connections hold a message with the same external id ('m1'), so a merged query could mix them up.
  const pairs = Array.from({ length: 100 }, () => [
    s.as(WS_A, () => msgRepo.findByMessage(a.connectionId, "m1")),
    s.as(WS_B, () => msgRepo.findByMessage(b.connectionId, "m1")),
  ]);
  const results = await Promise.all(pairs.map((p) => Promise.all(p)));
  assert.equal(results.length, 100);
  for (const [fromA, fromB] of results) {
    assert.ok(fromA, "A's row is never null");
    assert.ok(fromB, "B's row is never null");
    assert.equal(fromA.workspaceId, WS_A);
    assert.equal(fromA.connectionId, a.connectionId);
    assert.equal(fromB.workspaceId, WS_B);
    assert.equal(fromB.connectionId, b.connectionId);
  }
});

test("rls: an insert carrying another workspace's id is refused", { skip }, async () => {
  const a = await seed(WS_A, "ins-a");
  const b = await seed(WS_B, "ins-b");
  await assert.rejects(
    s.as(WS_A, () =>
      prisma.processedMessage.create({ data: { workspaceId: WS_B, connectionId: b.connectionId, externalId: "evil", originalLabels: [] } }),
    ),
    /row-level security/,
  );
  await assert.rejects(
    s.as(WS_A, () => prisma.label.create({ data: { workspaceId: WS_B, accountId: a.accountId, name: "evil" } })),
    /row-level security/,
  );
  // Updates and deletes cannot reach the other workspace either.
  const moved = await s.as(WS_A, () => prisma.processedMessage.updateMany({ where: { connectionId: b.connectionId }, data: { subject: "x" } }));
  const removed = await s.as(WS_A, () => prisma.connection.deleteMany({ where: { id: b.connectionId } }));
  assert.equal(moved.count, 0);
  assert.equal(removed.count, 0);
  assert.equal(await count("processed_messages", `external_id = 'evil'`), 0);
  assert.equal(await count("connections", `id = '${b.connectionId}'`), 1);
});

test("rls: a query outside any workspace sees no rows", { skip }, async () => {
  const a = await seed(WS_A, "none-a");
  assert.ok(await count("accounts") > 0);
  await s.as(null, async () => {
    assert.deepEqual(await prisma.account.findMany(), []);
    assert.deepEqual(await prisma.connection.findMany(), []);
    assert.deepEqual(await prisma.processedMessage.findMany(), []);
    assert.equal(await prisma.account.findUnique({ where: { id: a.accountId } }), null);
    await assert.rejects(prisma.account.create({ data: { displayName: "nobody" } }), /row-level security/);
  });
});

test("rls: shared tag tables work for both workspaces", { skip }, async () => {
  const keyword = `kw-${randomUUID()}`;
  await s.as(WS_A, () => tagRepo.updateTagLibrary(keyword, ["alpha", "beta"]));
  // The tag catalog has no workspace: what A recorded is what B reads (documented, shared on purpose).
  const seenByB = await s.as(WS_B, () => tagRepo.getTopTags(keyword));
  assert.deepEqual([...seenByB].sort(), ["alpha", "beta"]);
  await s.as(WS_B, () => tagRepo.updateTagLibrary(keyword, ["alpha"]));
  const seenByA = await s.as(WS_A, () => tagRepo.getTopTags(keyword));
  assert.equal(seenByA[0], "alpha");
});

// Every migration is safe to apply a second time (the host may replay them).
const NEW_MIGRATION = migrationNames().find((n) => n.endsWith("_connection_unique_per_workspace")) ?? "20261222090000_connection_unique_per_workspace";
const OLD_MIGRATION = "20261219120000_accounts_connections";

const rowCounts = async () => {
  const out: Record<string, number> = {};
  for (const table of ["accounts", "login_identities", "connections", "processed_messages", "labels", "label_connections", "reply_drafts"]) {
    out[table] = await count(table);
  }
  return out;
};

// Replaying runs in a scratch of its own: re-applying the older migration puts the old global index back, which would
// refuse the same address in two workspaces that the tests above create.
async function inOwnScratch(fn: () => Promise<void>): Promise<void> {
  const shared = s;
  s = await createScratch();
  try {
    await fn();
  } finally {
    await s.dispose();
    s = shared;
  }
}

const OLD_GLOBAL_INDEX = "connections_provider_provider_account_id_key";
const indexNames = async () =>
  (
    await s.admin.query<{ indexname: string }>(`select indexname from pg_indexes where schemaname = $1 and tablename = 'connections'`, [s.schema])
  ).rows.map((r) => r.indexname);

test("migration: the new migration applied twice is a no-op", { skip }, () =>
  inOwnScratch(async () => {
    await seed(WS_A, "mig-new");
    const before = await rowCounts();
    await s.applyMigration(NEW_MIGRATION);
    await s.applyMigration(NEW_MIGRATION);
    assert.deepEqual(await rowCounts(), before);
    const idx = await s.admin.query<{ indexdef: string }>(
      `select indexdef from pg_indexes where schemaname = $1 and tablename = 'connections' and indexdef ilike '%unique%'`,
      [s.schema],
    );
    assert.ok(idx.rows.some((r) => /workspace_id, provider, provider_account_id/.test(r.indexdef)), "per-workspace unique index exists");
    assert.ok(!(await indexNames()).includes(OLD_GLOBAL_INDEX), "the old global index is gone");
  }),
);

// NOT a no-op: 20261219120000 ends with `CREATE UNIQUE INDEX IF NOT EXISTS "connections_provider_provider_account_id_key"`,
// so replaying it after the newer migration puts the old GLOBAL index back. It cannot be edited (applied migrations are
// immutable), and Hina's migration ledger never replays an applied migration, so this only matters for a hand replay.
// The test pins what does happen: no error and no rows lost (the scratch data has no address in two workspaces, which
// would make the old index fail to build), and the old index reappears next to the per-workspace one.
test("migration: replaying 20261219120000 after the new one does not fail or lose rows, and brings the old global index back", { skip }, () =>
  inOwnScratch(async () => {
    await seed(WS_A, "mig-old");
    await s.applyMigration(NEW_MIGRATION);
    assert.ok(!(await indexNames()).includes(OLD_GLOBAL_INDEX), "before the replay the old index is absent");
    const before = await rowCounts();
    await s.applyMigration(OLD_MIGRATION);
    assert.deepEqual(await rowCounts(), before);
    const names = await indexNames();
    assert.ok(names.includes(OLD_GLOBAL_INDEX), "the old global index is back");
    assert.ok(names.includes("connections_workspace_id_provider_provider_account_id_key"), "the per-workspace index is still there");
  }),
);
