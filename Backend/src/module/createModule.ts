import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import type { CreateModule, HinaModule, ModuleContext } from "./contract";
import { bindDb, unbindDb } from "./db";
import { withoutBatching } from "./noBatching";
import { bindRuntime, unbindRuntime } from "./runtime";
import { settingsFrom } from "./settings";
import { resolveCryptoSecret } from "./cryptoSecret";
import { openGoogleApp } from "./googleApp";
import { createAuthenticated } from "./auth";
import { createShioriRouter } from "./router";
import { setEmailQueue } from "../queue/emailQueue";
import { setPublisher } from "../queue/publish";
import { RunJobsQueue } from "../queue/runJobsQueue";
import { registerJobs, stopRunTimers } from "../jobs/registerJobs";
import { Budget } from "./budget";
import { createReplyLimits } from "./replyLimits";
import { buildTools } from "./tools";

// Shiori as a Hina module. Everything it needs comes from `ctx` (config, logger, database, identity, jobs, clock); it
// reads no environment, opens no connection of its own beyond the pool the host hands out, and starts no server, worker
// or timer: ctx.jobs does the scheduling. Standalone Shiori calls this same function with a context built from its env.
//
// Binds process-wide seams (database, runtime, queue); onShutdown unbinds every one of them.
export const createModule: CreateModule = async (ctx: ModuleContext): Promise<HinaModule> => {
  const cryptoSecret = await resolveCryptoSecret(ctx.config.CRYPTO_SECRET, ctx.files);
  // Read key by key: ctx.config is the host's live view and is not copied.
  const settings = settingsFrom(
    new Proxy({} as Record<string, string | undefined>, {
      get: (_target, key: string) => (key === "CRYPTO_SECRET" ? cryptoSecret : ctx.config[key]),
    }),
  );
  const googleApp = await openGoogleApp(ctx.files, settings, () =>
    ctx.logger.error("keys/google-app.json is damaged: upload the Google file again"),
  );
  const budget = new Budget();
  const replyLimits = createReplyLimits();
  const pool = ctx.db.createPool(pg.Pool);
  const client = new PrismaClient({ adapter: new PrismaPg(pool, { schema: ctx.db.schema }) });

  const unwind = async (endPool: boolean) => {
    await client.$disconnect().catch(() => {});
    // On a normal shutdown the host ends the pools it handed out. A module that never got that far ends its own.
    if (endPool && !pool.ended) await pool.end().catch(() => {});
    // Timers of runs still in flight must not fire into an unbound runtime and database.
    stopRunTimers();
    budget.reset();
    replyLimits.reset();
    unbindDb();
    unbindRuntime();
    setEmailQueue(null);
    setPublisher(null);
  };

  // The caller never receives onShutdown when this throws, so a failure after the first binding undoes what was bound.
  let router: ReturnType<typeof createShioriRouter>;
  try {
    bindDb({ prisma: withoutBatching(client), schema: ctx.db.schema });
    bindRuntime({ settings, logger: ctx.logger, now: ctx.clock, random: ctx.random });
    setEmailQueue(new RunJobsQueue({ enqueue: ctx.jobs.enqueue.bind(ctx.jobs) }));
    // bind() throws on a host without ctx.connected (before Hina 877045c), so such a host refuses the module instead of
    // reading the mail of people who disconnected it.
    registerJobs({ jobs: ctx.jobs, db: ctx.db, now: ctx.clock, connected: ctx.connected.bind(ctx) });

    router = createShioriRouter({
      authenticated: createAuthenticated(ctx.auth.getAuth),
      tags: true,
      googleApp,
      replyLimiters: replyLimits,
    });
  } catch (err) {
    await unwind(true);
    throw err;
  }

  return {
    router,
    tools: buildTools({ budget }),
    async health() {
      try {
        await client.$queryRawUnsafe("select 1");
        return { ok: true, details: { ai: settings.aiServiceUrl ? "configured" : "not_configured" } };
      } catch {
        // No message: a driver error can carry the connection string.
        return { ok: false };
      }
    },
    async onShutdown() {
      await unwind(false);
    },
  };
};
