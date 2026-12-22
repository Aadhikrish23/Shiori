import http from "http";
import type { AddressInfo } from "net";
import type { Router } from "express";
import { createApp } from "./app";
import { validateConfig } from "./config/validate";
import { createModule } from "./module/createModule";
import { prisma } from "./module/db";
import { removeQueuedJobsFor } from "./queue/emailQueue";
import { setPublisher } from "./queue/publish";
import { setOnConnectionRemoved } from "./services/connectionService";
import { createBullJobs } from "./standalone/bullJobs";
import type { StandaloneJobs } from "./standalone/bullJobs";
import { createStandaloneContext, createStandaloneDb } from "./standalone/ctx";
import { readEnv } from "./standalone/env";
import { consoleLogger } from "./standalone/logger";
import { errorFields } from "./utils/logFields";
import { createRedisBus, redisPublisher, startSocketRelay } from "./standalone/socketRelay";
import type { RedisBus } from "./standalone/socketRelay";

// Standalone Shiori: the same createModule Hina loads, with a context built from this machine's environment, wrapped in
// what Hina would otherwise provide: sign-in and sessions (createApp), the HTTP server and sockets, Redis, the job runner.
// Nothing in here branches on "which mode": every difference is in what the context holds.

export interface StandaloneOptions {
  /** Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Listen port; defaults to PORT (0 picks a free one). */
  port?: number;
  /** Replaces Redis pub/sub (tests). */
  bus?: RedisBus;
  /** Replaces BullMQ + node-cron (tests). */
  jobs?: StandaloneJobs;
}

export interface StandaloneServer {
  port: number;
  server: http.Server;
  close(): Promise<void>;
}

export async function startStandalone(options: StandaloneOptions = {}): Promise<StandaloneServer> {
  const env = options.env ?? process.env;
  validateConfig(env);
  const e = readEnv(env);

  const bus = options.bus ?? createRedisBus(e.redisUrl);
  const jobs = options.jobs ?? createBullJobs({ redisUrl: e.redisUrl, logger: consoleLogger });
  const standaloneDb = createStandaloneDb({ connectionString: e.databaseUrl, schema: e.schema, logger: consoleLogger });

  // Undone in reverse order by close(): the server first, then the job runner, then the module and what it bound, last the
  // connections. Also what a failed start unwinds.
  const undo: (() => Promise<unknown> | unknown)[] = [];
  const close = async () => {
    for (const step of undo.splice(0).reverse()) {
      try {
        await step();
      } catch (err) {
        consoleLogger.error("shutdown step failed", errorFields(err));
      }
    }
  };

  try {
    await bus.connect();
    undo.push(() => bus.close());
    undo.push(() => standaloneDb.close());

    const module = await createModule(createStandaloneContext({ env: e, db: standaloneDb.db, jobs }));
    undo.push(() => module.onShutdown());

    // The schema must be reachable, not just the server.
    await prisma.account.count();
    console.log("Postgres connected (Prisma)");

    // A deleted connection must not leave queued jobs behind. A run that is already going finishes by itself: it finds the
    // connection gone and ends without writing anything.
    setOnConnectionRemoved(async (connectionId) => {
      await removeQueuedJobsFor(connectionId);
    });
    setPublisher(redisPublisher(bus));
    undo.push(() => {
      setOnConnectionRemoved(null);
      setPublisher(null);
    });
    undo.push(() => jobs.close());

    const { app, sessionMiddleware } = createApp({
      router: module.router as unknown as Router,
      sessionSecret: e.sessionSecret,
      trustProxy: e.trustProxy,
      hina: e.hina,
    });
    const server = http.createServer(app);
    const io = await startSocketRelay(server, sessionMiddleware, bus);
    undo.push(() => new Promise<void>((resolve) => void io.close(() => resolve())));

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port ?? e.port, () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    console.log(`🚀 Server running on port ${port}`);

    // The worker and the schedules start once the server is ready.
    jobs.start();
    console.log("🟢 Scheduler started...");

    let closing: Promise<void> | undefined;
    return { port, server, close: () => (closing ??= close()) };
  } catch (err) {
    await close();
    throw err;
  }
}
