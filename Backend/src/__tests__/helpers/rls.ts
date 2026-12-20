// Row-level-security harness: a scratch schema plus a restricted role, set up the way the Hina host sets up a module
// (E:\Hina\apps\host\src\db.ts: `provisionModule` and `workspacePoolClass`). Needs a real Postgres (roles and policies are
// not available in Prisma's dev PGlite), given by SHIORI_RLS_ADMIN_URL; tests skip without it.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { test } from "node:test";
import path from "node:path";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/client";
import { bindDb } from "../../module/db";
import { withoutBatching } from "../../module/noBatching";
import { bound } from "./bootstrap";

export const rlsAvailable = (): boolean => !!process.env.SHIORI_RLS_ADMIN_URL;

export const rlsSkipReason =
  "SHIORI_RLS_ADMIN_URL is not set: row-level security needs a real Postgres with a superuser (not Prisma dev), so these tests are skipped";

// In CI the RLS suites must run: a missing SHIORI_RLS_ADMIN_URL there is a failure, not a quiet skip. Call once per suite file.
export function failInCiWithoutRls(suite: string): void {
  if (process.env.CI && !rlsAvailable()) {
    test(`${suite}: SHIORI_RLS_ADMIN_URL must be set in CI (the RLS suites may not be skipped)`, () => {
      throw new Error(rlsSkipReason);
    });
  }
}

const migrationsDir = path.join(__dirname, "..", "..", "..", "prisma", "migrations");

// Tables the host declares as shared (no workspace_id, no row-level security).
const SHARED_TABLES = new Set(["tag_library", "tag_counts"]);

const q = (ident: string): string => `"${ident.replace(/"/g, '""')}"`;

const workspaceStore = new AsyncLocalStorage<string | null>();

// A copy of the host's `workspacePoolClass`: every checkout tells Postgres which workspace it belongs to.
// The workspace is read at connect() time, in the caller's context (a queued checkout completes later, in someone else's).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function workspacePoolClass<B extends new (...args: any[]) => any>(Base: B): B {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return class WorkspacePool extends (Base as any) {
    connect(cb?: any): any {
      const workspace = workspaceStore.getStore() ?? "";
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const apply = (client: any) => client.query("select set_config('app.workspace_id', $1, false)", [workspace]);
      if (typeof cb === "function") {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return super.connect((err: Error | undefined, client: any, done: (e?: Error) => void) => {
          if (err || !client) return cb(err, client, done);
          apply(client).then(
            () => cb(undefined, client, done),
            (e: Error) => {
              done(e);
              cb(e, undefined, () => {});
            },
          );
        });
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return super.connect().then(async (client: any) => {
        try {
          await apply(client);
        } catch (e) {
          client.release(e as Error);
          throw e;
        }
        return client;
      });
    }
  } as unknown as B;
}

export interface Scratch {
  schema: string;
  /** Runs fn with that workspace on every pool checkout (null = a job outside any request). */
  as<T>(workspaceId: string | null, fn: () => Promise<T>): Promise<T>;
  /** Superuser pool (bypasses row-level security, search_path is the default) for seeding and inspecting. */
  admin: pg.Pool;
  /** Applies one migration file again, in its own transaction with the scratch schema first on the search path. */
  applyMigration(name: string): Promise<void>;
  dispose(): Promise<void>;
}

export function migrationNames(): string[] {
  return fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(migrationsDir, e.name, "migration.sql")))
    .map((e) => e.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export async function createScratch(): Promise<Scratch> {
  const adminUrl = process.env.SHIORI_RLS_ADMIN_URL;
  if (!adminUrl) throw new Error(rlsSkipReason);

  const id = randomBytes(5).toString("hex");
  const schema = `shiori_rls_${id}`;
  const role = `shiori_rls_${id}`;
  const password = randomBytes(16).toString("hex");

  const admin = new pg.Pool({ connectionString: adminUrl, max: 4 });
  let rolePool: pg.Pool | null = null;
  let client: PrismaClient | null = null;
  let disposed = false;

  // Each step has its own try/catch so one failure does not skip the rest; the first error is rethrown at the end.
  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    let failure: unknown;
    const step = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        failure ??= e;
      }
    };
    bindDb(bound); // never leave the seam on a client that is about to close
    if (client) await step(() => client!.$disconnect());
    if (rolePool) await step(() => rolePool!.end().catch(() => {})); // the adapter may have ended it already
    await step(() => admin.query(`drop schema if exists ${q(schema)} cascade`));
    await step(async () => {
      const exists = await admin.query("select 1 from pg_roles where rolname = $1", [role]);
      if (exists.rowCount) {
        await admin.query(`drop owned by ${q(role)}`);
        await admin.query(`drop role ${q(role)}`);
      }
    });
    await step(() => admin.end());
    if (failure) throw failure;
  };

  try {
    await admin.query(`create schema ${q(schema)}`);

    // Migrations in name order, each in its own transaction, the scratch schema first on the search path.
    const applyMigration = async (name: string): Promise<void> => {
      const sql = fs.readFileSync(path.join(migrationsDir, name, "migration.sql"), "utf8");
      const c = await admin.connect();
      try {
        await c.query("begin");
        await c.query(`set local search_path = ${q(schema)}, pg_temp`);
        await c.query(sql);
        await c.query("commit");
      } catch (err) {
        await c.query("rollback").catch(() => {});
        throw new Error(`migration ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        c.release();
      }
    };
    for (const name of migrationNames()) await applyMigration(name);

    // The role the module runs as: no superuser, no bypass of row-level security.
    await admin.query(`create role ${q(role)} login password '${password}' nosuperuser nocreatedb nocreaterole nobypassrls`);
    await admin.query(`alter role ${q(role)} set search_path = ${q(schema)}`);
    await admin.query(`alter role ${q(role)} set statement_timeout = '30s'`);

    // Lock down every table that is not shared: workspace_id must be uuid not null, then enable + force row-level security.
    const tables = await admin.query<{ relname: string; has_ws: boolean }>(
      `select c.relname,
              coalesce(bool_or(a.attname = 'workspace_id' and a.attnotnull and format_type(a.atttypid, a.atttypmod) = 'uuid'), false) as has_ws
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         left join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        where n.nspname = $1 and c.relkind in ('r', 'p')
        group by c.relname`,
      [schema],
    );
    const missing = tables.rows.filter((t) => !SHARED_TABLES.has(t.relname) && !t.has_ws).map((t) => t.relname);
    if (missing.length > 0) throw new Error(`tables without "workspace_id uuid not null" and not shared: ${missing.join(", ")}`);
    const scope = `workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid`;
    for (const t of tables.rows) {
      const table = `${q(schema)}.${q(t.relname)}`;
      if (SHARED_TABLES.has(t.relname)) {
        await admin.query(`alter table ${table} disable row level security`);
        continue;
      }
      await admin.query(`alter table ${table} enable row level security`);
      await admin.query(`alter table ${table} force row level security`);
      await admin.query(`drop policy if exists hina_workspace on ${table}`);
      await admin.query(`create policy hina_workspace on ${table} using (${scope}) with check (${scope})`);
    }
    await admin.query(`revoke all on schema ${q(schema)} from ${q(role)}`);
    await admin.query(`grant usage on schema ${q(schema)} to ${q(role)}`);
    await admin.query(`grant select, insert, update, delete on all tables in schema ${q(schema)} to ${q(role)}`);
    await admin.query(`grant usage, select on all sequences in schema ${q(schema)} to ${q(role)}`);

    const url = new URL(adminUrl);
    // The harness pins the session timezone to UTC so timestamps compare the same on any machine.
    const WorkspacePool = workspacePoolClass(pg.Pool);
    rolePool = new WorkspacePool({
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      user: role,
      password,
      max: 10,
      options: "-c timezone=UTC",
    });
    client = new PrismaClient({ adapter: new PrismaPg(rolePool as pg.Pool, { schema }) });
    const prisma = withoutBatching(client);

    let depth = 0;
    const as = async <T>(workspaceId: string | null, fn: () => Promise<T>): Promise<T> => {
      bindDb({ prisma, schema });
      depth++;
      try {
        // Awaited inside run(): a Prisma call is a lazy thenable that only reaches the pool when awaited, and it must do
        // that here, in this workspace's context, not after run() has returned.
        return await workspaceStore.run(workspaceId, async () => await fn());
      } finally {
        // Concurrent as() calls share one binding; the standalone binding comes back when the last one ends.
        if (--depth === 0) bindDb(bound);
      }
    };

    return { schema, as, admin, applyMigration, dispose };
  } catch (err) {
    await dispose().catch(() => {});
    throw err;
  }
}
