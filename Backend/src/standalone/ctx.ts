import pg from "pg";
import type { AiApi, AuthInfo, FilesApi, JobsApi, Logger, ModuleContext, ModuleDb, SqlClient, SqlPool } from "../module/contract";
import { ProblemError } from "../module/contract";
import { assertSchemaName } from "../module/db";
import type { AuthRequest } from "../types/express";
import type { StandaloneEnv } from "./env";
import { errorFields } from "../utils/logFields";
import { consoleLogger } from "./logger";

// The module context standalone Shiori hands to createModule (the same one the Hina host builds, from different parts).

type PoolClass<P> = new (config: Record<string, unknown>) => P;

export interface StandaloneDb {
  db: ModuleDb;
  /** Ends every pool this database handed out. */
  close(): Promise<void>;
}

// A session timezone of UTC (Hina convention) so time-of-day logic never depends on the machine.
const poolConfig = (connectionString: string): Record<string, unknown> => ({ connectionString, options: "-c timezone=UTC" });

// The module's database access without a host: the one Postgres of this install, no row-level security. Whatever scoping
// there is comes from the module's own filters, which is why `forEachWorkspace` can simply visit every workspace.
export function createStandaloneDb(o: { connectionString: string; schema: string; logger: Logger; Pool?: typeof pg.Pool }): StandaloneDb {
  assertSchemaName(o.schema);
  const Base = o.Pool ?? pg.Pool;
  const pools: pg.Pool[] = [];
  const track = (pool: pg.Pool) => {
    pool.on("error", (err: Error) => o.logger.warn("module pool error", errorFields(err)));
    pools.push(pool);
    return pool;
  };
  const pool = track(new Base(poolConfig(o.connectionString)));

  const db: ModuleDb = {
    schema: o.schema,
    pool: pool as unknown as SqlPool,
    createPool: <P>(PoolClassArg: PoolClass<P>): P => track(new PoolClassArg(poolConfig(o.connectionString)) as unknown as pg.Pool) as unknown as P,
    async forEachWorkspace(fn: (workspaceId: string) => Promise<void>): Promise<void> {
      // Every workspace that has an account, one after another. Like the host, a failure in one is logged and the rest still run.
      const rows = (await pool.query(`select distinct workspace_id from "${o.schema}"."accounts" order by workspace_id`)).rows as { workspace_id: string }[];
      for (const { workspace_id: workspaceId } of rows) {
        try {
          await fn(workspaceId);
        } catch (err) {
          o.logger.error("job failed for a workspace", { workspaceId, ...errorFields(err) });
        }
      }
    },
    async withWorkspace<T>(_auth: AuthInfo, fn: (client: SqlClient) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const out = await fn(client as unknown as SqlClient);
        await client.query("commit");
        return out;
      } catch (err) {
        await client.query("rollback").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };

  return {
    db,
    async close() {
      await Promise.allSettled(pools.map((p) => p.end()));
    },
  };
}

// Identity is the browser session: requireAuth (the guard app.ts mounts in front of the module router) has put the account
// on req.user. Nothing else (body, query, headers) is ever read.
export const getAuthFromSession = (req: unknown): AuthInfo => {
  const user = (req as AuthRequest | undefined)?.user;
  if (!user) throw new ProblemError(401, "unauthenticated", "Sign in to continue.");
  return { userId: user.id, workspaceId: user.workspaceId, roles: [] };
};

const unused = (what: string) => () => {
  throw new Error(`${what} is not used by Shiori`);
};
const noFiles: FilesApi = { put: unused("ctx.files"), get: unused("ctx.files"), delete: unused("ctx.files") };
const noAi: AiApi = { post: unused("ctx.ai") };

export function createStandaloneContext(parts: { env: StandaloneEnv; db: ModuleDb; jobs: JobsApi; logger?: Logger }): ModuleContext {
  return {
    moduleId: "shiori",
    config: parts.env.config,
    logger: parts.logger ?? consoleLogger,
    db: parts.db,
    auth: { getAuth: getAuthFromSession },
    // There is no connect switch outside Hina: an account that exists is in use.
    connected: async () => true,
    jobs: parts.jobs,
    files: noFiles,
    ai: noAi,
    clock: () => new Date(),
    random: Math.random,
  };
}
