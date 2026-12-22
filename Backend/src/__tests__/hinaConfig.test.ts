import "dotenv/config";
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { Client } from "pg";
import { readEnv } from "../standalone/env";
import { authorizeUrl, createPkce, randomState } from "../standalone/hinaAuth";

// Sign in with Hina is optional for standalone: three variables switch it on, none leaves it off.

const base = { DATABASE_URL: "postgres://u:p@h:5432/d?schema=abc" };

test("hina config: absent when none of the three vars is set", () => {
  assert.equal(readEnv({ ...base }).hina, undefined);
  assert.equal(readEnv({ ...base, HINA_URL: "", HINA_CLIENT_ID: " ", HINA_REDIRECT_URI: "" }).hina, undefined, "blank counts as unset");
});

test("hina config: two of three is a startup error that names the missing key and no value", () => {
  const url = "https://hina.secret-host.test";
  const clientId = "secret-client-id";
  assert.throws(
    () => readEnv({ ...base, HINA_URL: url, HINA_CLIENT_ID: clientId }),
    (e: Error) => /HINA_REDIRECT_URI/.test(e.message) && !/HINA_URL|HINA_CLIENT_ID/.test(e.message) && !e.message.includes("secret"),
  );
  assert.throws(
    () => readEnv({ ...base, HINA_REDIRECT_URI: "http://localhost:3000/cb" }),
    (e: Error) => /HINA_URL/.test(e.message) && /HINA_CLIENT_ID/.test(e.message) && !/HINA_REDIRECT_URI/.test(e.message) && !e.message.includes("localhost"),
  );
});

test("hina config: all three give { url, clientId, redirectUri } with trailing slash trimmed", () => {
  const e = readEnv({
    ...base,
    HINA_URL: "https://hina.example.test//",
    HINA_CLIENT_ID: "shiori-web",
    HINA_REDIRECT_URI: "http://localhost:3000/api/auth/hina/callback",
  });
  assert.deepEqual(e.hina, { url: "https://hina.example.test", clientId: "shiori-web", redirectUri: "http://localhost:3000/api/auth/hina/callback" });
  assert.equal("HINA_URL" in e.config, false, "the module never sees the Hina sign-in settings");
});

test("hina config: shapes are checked without echoing a value", () => {
  const ok = { HINA_URL: "https://h.test", HINA_CLIENT_ID: "c", HINA_REDIRECT_URI: "https://app.test/cb" };
  const bad = (patch: Record<string, string>, key: string) =>
    assert.throws(
      () => readEnv({ ...base, ...ok, ...patch }),
      (e: Error) => e.message.includes(key) && !Object.values(patch).some((v) => e.message.includes(v)),
    );
  bad({ HINA_URL: "not a url" }, "HINA_URL");
  bad({ HINA_URL: "ftp://h.test" }, "HINA_URL");
  bad({ HINA_URL: "http://public-host.test" }, "HINA_URL"); // http only on loopback
  assert.ok(readEnv({ ...base, ...ok, HINA_URL: "http://localhost:4000" }).hina);
  bad({ HINA_REDIRECT_URI: "nonsense" }, "HINA_REDIRECT_URI");
  bad({ HINA_REDIRECT_URI: "http://public-host.test/cb" }, "HINA_REDIRECT_URI"); // http only on loopback
  assert.ok(readEnv({ ...base, ...ok, HINA_REDIRECT_URI: "http://127.0.0.1:3000/cb" }).hina);
});

test("hinaAuth: createPkce verifier/challenge pair verifies (S256) and authorizeUrl carries response_type code, client_id, redirect_uri, code_challenge_method S256, state", () => {
  const { verifier, challenge } = createPkce();
  assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"));
  assert.ok(verifier.length >= 43 && /^[A-Za-z0-9_-]+$/.test(verifier));
  const state = randomState();
  const u = new URL(authorizeUrl({ hinaUrl: "https://h.test/", clientId: "shiori-web", redirectUri: "http://localhost:3000/cb", challenge, state }));
  assert.equal(u.origin + u.pathname, "https://h.test/hina/oauth/authorize");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("client_id"), "shiori-web");
  assert.equal(u.searchParams.get("redirect_uri"), "http://localhost:3000/cb");
  assert.equal(u.searchParams.get("code_challenge"), challenge);
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("state"), state);
});

// ---- the migration -------------------------------------------------------------------------------------------------

const migrationsDir = path.join(__dirname, "..", "..", "prisma", "migrations");
const url = new URL(process.env.DATABASE_URL!);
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

test("login kind: 'hina' can be stored and the migration applied twice is a no-op", async () => {
  const names = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(migrationsDir, e.name, "migration.sql")))
    .map((e) => e.name)
    .sort();
  const mine = names.find((n) => n.endsWith("_login_kind_hina"));
  assert.ok(mine, "the migration folder exists");
  const sql = fs.readFileSync(path.join(migrationsDir, mine, "migration.sql"), "utf8");
  const code = sql.replace(/--.*$/gm, "");
  assert.ok(!/^\s*(begin|commit)\s*;/im.test(code), "no transaction control");
  assert.ok(!/'hina'/.test(code.replace(/ADD VALUE IF NOT EXISTS 'hina'/i, "")), "nothing in the file uses the new value");

  const scratch = `mig_hina_${Date.now()}`;
  await client.query(`create schema "${scratch}"`);
  try {
    const c = new Client({ connectionString });
    await c.connect();
    try {
      await c.query(`set search_path to "${scratch}"`);
      for (const name of names.filter((n) => n <= mine)) await c.query(fs.readFileSync(path.join(migrationsDir, name, "migration.sql"), "utf8"));
      await c.query(sql); // second application
      await c.query(sql); // and a third

      const labels = await c.query(
        `select e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid join pg_namespace n on n.oid = t.typnamespace
          where n.nspname = $1 and t.typname = 'LoginKind' order by e.enumsortorder`,
        [scratch],
      );
      assert.deepEqual(labels.rows.map((r) => r.enumlabel), ["password", "google", "hina"]);

      const ws = "88888888-8888-4888-8888-888888888888";
      await c.query(`insert into accounts (id, workspace_id) values ('99999999-9999-4999-8999-999999999999', $1)`, [ws]);
      await c.query(
        `insert into login_identities (id, workspace_id, account_id, kind, subject) values (gen_random_uuid(), $1, '99999999-9999-4999-8999-999999999999', 'hina', 'user-1')`,
        [ws],
      );
      assert.equal((await c.query(`select count(*)::int as n from login_identities where kind = 'hina'`)).rows[0].n, 1);
    } finally {
      await c.end();
    }
  } finally {
    await client.query(`drop schema "${scratch}" cascade`);
  }
});
