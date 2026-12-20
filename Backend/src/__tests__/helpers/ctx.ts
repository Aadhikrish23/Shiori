import type { JobsApi, Logger, ModuleContext } from "../../module/contract";
import { createStandaloneContext, createStandaloneDb } from "../../standalone/ctx";
import type { StandaloneDb } from "../../standalone/ctx";
import { readEnv } from "../../standalone/env";
import type { StandaloneJobs } from "../../standalone/bullJobs";

// A module context built from explicit values (no .env, no Redis). The one thing it needs from the machine is the dev
// database URL, which every test of this suite already uses.
export const TEST_SECRET = "0123456789abcdef0123456789abcdef";

export const testEnvironment = (extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  DATABASE_URL: process.env.DATABASE_URL,
  CRYPTO_SECRET: TEST_SECRET,
  GOOGLE_CLIENT_ID: "test-client-id",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
  GOOGLE_LOGIN_REDIRECT_URI: "http://localhost:3000/api/auth/google/callback",
  GOOGLE_CONNECT_REDIRECT_URI: "http://localhost:3000/api/connections/google/callback",
  SESSION_SECRET: "test-session-secret",
  PORT: "0",
  ...extra,
});

export interface FakeJobs extends StandaloneJobs {
  handlers: Map<string, (payload: unknown) => Promise<void>>;
  schedules: { name: string; cron: string; fn: () => Promise<void> }[];
  enqueued: { name: string; payload: any }[];
  started: number;
  closed: number;
  failEnqueue: boolean;
}

// A ctx.jobs that records what the module registers and queues, and never runs anything by itself.
export const fakeJobs = (): FakeJobs => {
  const self: FakeJobs = {
    handlers: new Map(),
    schedules: [],
    enqueued: [],
    started: 0,
    closed: 0,
    failEnqueue: false,
    handle(name, fn) {
      self.handlers.set(name, fn);
    },
    schedule(name, cron, fn) {
      self.schedules.push({ name, cron, fn });
    },
    async enqueue(name, payload) {
      if (self.failEnqueue) throw new Error("queue down");
      self.enqueued.push({ name, payload: JSON.parse(JSON.stringify(payload)) });
    },
    start() {
      self.started++;
    },
    async close() {
      self.closed++;
    },
  };
  return self;
};

export const recordingLogger = (): Logger & { lines: { level: string; message: string; fields?: Record<string, unknown> }[] } => {
  const lines: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
  const make = (base: Record<string, unknown>): Logger => ({
    info: (message, fields) => void lines.push({ level: "info", message, fields: { ...base, ...fields } }),
    warn: (message, fields) => void lines.push({ level: "warn", message, fields: { ...base, ...fields } }),
    error: (message, fields) => void lines.push({ level: "error", message, fields: { ...base, ...fields } }),
    child: (fields) => make({ ...base, ...fields }),
  });
  return Object.assign(make({}), { lines });
};

export interface TestContext {
  ctx: ModuleContext;
  jobs: FakeJobs;
  logger: ReturnType<typeof recordingLogger>;
  standaloneDb: StandaloneDb;
}

export const testContext = (o: { config?: Record<string, string | undefined>; jobs?: JobsApi & Partial<FakeJobs> } = {}): TestContext => {
  const env = readEnv(testEnvironment(o.config));
  const logger = recordingLogger();
  const standaloneDb = createStandaloneDb({ connectionString: env.databaseUrl, schema: env.schema, logger });
  const jobs = (o.jobs as FakeJobs | undefined) ?? fakeJobs();
  const ctx = createStandaloneContext({ env: { ...env, config: { ...env.config, ...(o.config ?? {}) } }, db: standaloneDb.db, jobs, logger });
  return { ctx, jobs, logger, standaloneDb };
};
