import "dotenv/config";
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

// Test 1 inspects the real dev schema after `prisma migrate deploy`.
// Test 2 replays the init + accounts_connections migrations inside a scratch schema, so it never
// depends on the old tables still existing in the dev schema.

const migrationsDir = path.join(__dirname, "..", "..", "prisma", "migrations");
const readMigration = (suffix: string) => {
  const dir = fs.readdirSync(migrationsDir).find((d) => d.endsWith(suffix));
  assert.ok(dir, `migration folder *${suffix} must exist`);
  return fs.readFileSync(path.join(migrationsDir, dir, "migration.sql"), "utf8");
};

const url = new URL(process.env.DATABASE_URL!);
const devSchema = url.searchParams.get("schema") ?? "shiori";
url.searchParams.delete("schema"); // pg does not understand it
const connectionString = url.toString();

let client: Client;
before(async () => {
  client = new Client({ connectionString });
  await client.connect();
});
after(async () => {
  await client.end();
});

test("migration: new tables exist, old user_id is gone, provider account is unique per workspace", async () => {
  const tables = await client.query(
    `select table_name from information_schema.tables where table_schema = $1`,
    [devSchema],
  );
  const names = tables.rows.map((r) => r.table_name);
  for (const t of [
    "accounts",
    "login_identities",
    "connections",
    "processed_messages",
    "label_connections",
    "verification_tokens",
  ]) {
    assert.ok(names.includes(t), `table ${t} should exist`);
  }
  assert.ok(!names.includes("profiles"), "profiles should be dropped");
  assert.ok(!names.includes("processed_emails"), "processed_emails should be renamed");

  const cols = await client.query(
    `select table_name, column_name, data_type from information_schema.columns
      where table_schema = $1 and table_name = any($2)`,
    [devSchema, ["processed_messages", "labels", "connections"]],
  );
  const has = (t: string, c: string) => cols.rows.find((r) => r.table_name === t && r.column_name === c);
  assert.ok(!has("processed_messages", "user_id"), "processed_messages has no user_id");
  assert.ok(has("processed_messages", "connection_id"));
  assert.ok(has("labels", "account_id"));
  for (const t of ["processed_messages", "labels", "connections"]) {
    assert.equal(has(t, "workspace_id")?.data_type, "uuid", `${t}.workspace_id is uuid`);
  }

  const idx = await client.query(
    `select indexdef from pg_indexes where schemaname = $1 and tablename = 'connections'`,
    [devSchema],
  );
  const unique = idx.rows.find(
    (r) => /UNIQUE/i.test(r.indexdef) && /workspace_id, provider, provider_account_id/.test(r.indexdef),
  );
  assert.ok(unique, "connections has a unique index on (workspace_id, provider, provider_account_id)");
});

test("migration: data section moves one profile into account + identity + connection", async () => {
  const scratch = `mig_test_${Date.now()}`;
  const profileId = "11111111-1111-4111-8111-111111111111";
  const sql = readMigration("_accounts_connections");
  const init = readMigration("_init");

  await client.query(`create schema "${scratch}"`);
  try {
    // A dedicated connection whose search_path is only the scratch schema.
    const c = new Client({ connectionString });
    await c.connect();
    try {
      await c.query(`set search_path to "${scratch}"`);
      await c.query(init);

      await c.query(
        `insert into profiles (id, email, "accessToken", "refreshToken", plan, "scheduleEnabled", "intervalMinutes", "isRunning")
         values ($1, 'old@gmail.com', 'enc-access', 'enc-refresh', 'premium', true, 15, false)`,
        [profileId],
      );
      for (const m of ["m1", "m2"]) {
        await c.query(
          `insert into processed_emails (id, "userId", "messageId", subject, snippet, action, "isImportant", "originalLabels")
           values (gen_random_uuid(), $1, $2, 'subj', 'enc-snip', 'needs_action', true, array['INBOX','UNREAD'])`,
          [profileId, m],
        );
      }
      await c.query(
        `insert into labels (id, "userId", name, tags, description)
         values (gen_random_uuid(), $1, 'work', array['jira'], 'desc')`,
        [profileId],
      );

      await c.query(sql);

      const one = async (q: string) => (await c.query(q)).rows;
      const accounts = await one(`select * from accounts`);
      assert.equal(accounts.length, 1);
      assert.equal(accounts[0].id, profileId);
      assert.equal(accounts[0].plan, "premium");
      assert.ok(accounts[0].workspace_id, "account workspace_id is set");

      const idents = await one(`select * from login_identities`);
      assert.equal(idents.length, 1);
      assert.equal(idents[0].kind, "google");
      assert.equal(idents[0].subject, "old@gmail.com");
      assert.equal(idents[0].account_id, profileId);

      const conns = await one(`select * from connections`);
      assert.equal(conns.length, 1);
      assert.equal(conns[0].id, profileId, "connection reuses the old profile id");
      assert.equal(conns[0].account_id, profileId);
      assert.equal(conns[0].provider, "gmail");
      assert.equal(conns[0].address, "old@gmail.com");
      assert.equal(conns[0].provider_account_id, "old@gmail.com");
      assert.equal(conns[0].access_token, "enc-access");
      assert.equal(conns[0].refresh_token, "enc-refresh");
      assert.equal(conns[0].status, "active");
      assert.equal(conns[0].schedule_enabled, true);
      assert.equal(conns[0].interval_minutes, 15);

      const msgs = await one(`select * from processed_messages`);
      assert.equal(msgs.length, 2);
      assert.deepEqual(msgs.map((m) => m.external_id).sort(), ["m1", "m2"]);
      for (const m of msgs) {
        assert.equal(m.connection_id, profileId);
        assert.equal(m.is_important, true);
        assert.deepEqual(m.original_labels, ["INBOX", "UNREAD"]);
      }

      const labels = await one(`select * from labels`);
      assert.equal(labels.length, 1);
      assert.equal(labels[0].account_id, profileId);
      assert.deepEqual(labels[0].tags, ["jira"]);

      const ws = new Set([
        accounts[0].workspace_id,
        idents[0].workspace_id,
        conns[0].workspace_id,
        labels[0].workspace_id,
        ...msgs.map((m) => m.workspace_id),
      ]);
      assert.equal(ws.size, 1, "all workspace_id values are equal");
      assert.ok(!ws.has(null), "none is null");

      const gone = await one(
        `select to_regclass('profiles') as p, to_regclass('processed_emails') as e`,
      );
      assert.equal(gone[0].p, null);
      assert.equal(gone[0].e, null);

      // Re-running the migration is a no-op.
      await c.query(sql);
      for (const [table, n] of [
        ["accounts", 1],
        ["login_identities", 1],
        ["connections", 1],
        ["processed_messages", 2],
        ["labels", 1],
      ] as const) {
        const r = await one(`select count(*)::int as n from ${table}`);
        assert.equal(r[0].n, n, `${table} count unchanged after re-run`);
      }

      // The auth migration adds the two columns and backfills emails (idempotent).
      const authSql = readMigration("_auth_pending_hash_and_email");
      const wsId = idents[0].workspace_id;
      await c.query(
        `insert into accounts (id, workspace_id) values ('22222222-2222-4222-8222-222222222222', $1)`,
        [wsId],
      );
      await c.query(
        `insert into login_identities (id, workspace_id, account_id, kind, subject)
         values (gen_random_uuid(), $1, '22222222-2222-4222-8222-222222222222', 'password', 'Pw@Example.com'),
                (gen_random_uuid(), $1, '22222222-2222-4222-8222-222222222222', 'google', '1234567890')`,
        [wsId],
      );
      await c.query(authSql);
      await c.query(authSql);
      const byKind = Object.fromEntries(
        (await one(`select kind, subject, email from login_identities order by subject`)).map((r) => [r.subject, r.email]),
      );
      assert.equal(byKind["old@gmail.com"], "old@gmail.com", "google row keyed by email is backfilled");
      assert.equal(byKind["Pw@Example.com"], "pw@example.com", "password email is lowercased");
      assert.equal(byKind["1234567890"], null, "a sub is not an address");
      const tokenCols = await one(
        `select column_name from information_schema.columns
          where table_schema = current_schema() and table_name = 'verification_tokens'`,
      );
      assert.ok(tokenCols.some((r) => r.column_name === "pending_password_hash"));

      // The per-workspace unique migration: old-shape rows survive and the index now starts with workspace_id.
      const uniqueSql = readMigration("_connection_unique_per_workspace");
      const uniqueIndexes = async () =>
        (
          await one(
            `select indexname, indexdef from pg_indexes
              where schemaname = current_schema() and tablename = 'connections' and indexdef ilike '%unique%'`,
          )
        ).filter((r) => /provider_account_id/.test(r.indexdef));
      assert.equal((await uniqueIndexes()).length, 1);
      assert.ok(!/workspace_id/.test((await uniqueIndexes())[0].indexdef), "before: the index spans workspaces");
      await c.query(uniqueSql);
      const after = await uniqueIndexes();
      assert.equal(after.length, 1, "exactly one unique index on the provider account");
      assert.match(after[0].indexdef, /workspace_id, provider, provider_account_id/);
      assert.equal((await one(`select count(*)::int as n from connections`))[0].n, 1, "seeded connection survives");
      assert.equal((await one(`select address from connections`))[0].address, "old@gmail.com");
      assert.equal((await one(`select count(*)::int as n from processed_messages`))[0].n, 2);
      // The same address now fits in a second workspace, and not twice in the first.
      const otherWs = "33333333-3333-4333-8333-333333333333";
      const insertConn = (ws: string, account: string) =>
        c.query(
          `insert into connections (id, workspace_id, account_id, provider, address, provider_account_id, access_token, refresh_token)
           values (gen_random_uuid(), $1, $2, 'gmail', 'old@gmail.com', 'old@gmail.com', 'a', 'r')`,
          [ws, account],
        );
      await c.query(`insert into accounts (id, workspace_id) values ('44444444-4444-4444-8444-444444444444', $1)`, [otherWs]);
      await insertConn(otherWs, "44444444-4444-4444-8444-444444444444");
      await assert.rejects(insertConn(otherWs, "44444444-4444-4444-8444-444444444444"), /unique|duplicate/i);
      await c.query(uniqueSql); // twice is a no-op
      assert.equal((await uniqueIndexes()).length, 1);
    } finally {
      await c.end();
    }
  } finally {
    await client.query(`drop schema "${scratch}" cascade`);
  }
});

// Replays every migration in a scratch schema, then the run_jobs one again (and again): re-running is a no-op.
test("migration: run_jobs migration applied twice is a no-op", async () => {
  const scratch = `mig_runjobs_${Date.now()}`;
  const names = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(migrationsDir, e.name, "migration.sql")))
    .map((e) => e.name)
    .sort();
  const sql = readMigration("_run_jobs");
  // (The guarded type creation is a DO block, whose body starts with BEGIN: only a statement of its own counts.)
  const code = sql.replace(/--.*$/gm, ""); // the header comment names these words on purpose
  assert.ok(!/^\s*(begin|commit)\s*;/im.test(code) && !/\bconcurrently\b/i.test(code), "no transaction control, no CONCURRENTLY");

  await client.query(`create schema "${scratch}"`);
  try {
    const c = new Client({ connectionString });
    await c.connect();
    try {
      await c.query(`set search_path to "${scratch}"`);
      for (const name of names) await c.query(fs.readFileSync(path.join(migrationsDir, name, "migration.sql"), "utf8"));

      const ws = "55555555-5555-4555-8555-555555555555";
      await c.query(`insert into accounts (id, workspace_id) values ('66666666-6666-4666-8666-666666666666', $1)`, [ws]);
      await c.query(
        `insert into connections (id, workspace_id, account_id, provider, address, provider_account_id, access_token, refresh_token)
         values ('77777777-7777-4777-8777-777777777777', $1, '66666666-6666-4666-8666-666666666666', 'gmail', 'a@x.test', 'a@x.test', 'a', 'r')`,
        [ws],
      );
      const insertRun = () =>
        c.query(
          `insert into run_jobs (id, workspace_id, connection_id, job_key, kind, payload, updated_at)
           values (gen_random_uuid(), $1, '77777777-7777-4777-8777-777777777777', 'k1', 'free', '{}', now())`,
          [ws],
        );
      await insertRun();

      await c.query(sql); // second application
      await c.query(sql); // and a third

      assert.equal((await c.query(`select count(*)::int as n from run_jobs`)).rows[0].n, 1, "the row survives");
      const indexes = (await c.query(`select indexname from pg_indexes where schemaname = current_schema() and tablename = 'run_jobs'`)).rows.map((r) => r.indexname);
      assert.deepEqual(indexes.sort(), ["run_jobs_pkey", "run_jobs_workspace_id_connection_id_state_idx", "run_jobs_workspace_id_job_key_key"]);
      const types = await c.query(`select count(*)::int as n from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = $1 and t.typname = 'RunState'`, [scratch]);
      assert.equal(types.rows[0].n, 1, "one RunState type");
      await assert.rejects(insertRun(), /unique|duplicate/i); // the key is unique per workspace
      await c.query(`delete from connections where id = '77777777-7777-4777-8777-777777777777'`);
      assert.equal((await c.query(`select count(*)::int as n from run_jobs`)).rows[0].n, 0, "the run goes with its connection");
    } finally {
      await c.end();
    }
  } finally {
    await client.query(`drop schema "${scratch}" cascade`);
  }
});
