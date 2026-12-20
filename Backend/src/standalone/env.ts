import "dotenv/config";

// The environment standalone Shiori runs on. This is the only place of the standalone shell that reads process.env for the
// module (config/index.ts and db/prisma.ts keep reading it for the session, CORS and the sockets). Everything the module
// graph needs reaches it as plain values: `config` becomes ctx.config, the rest feeds the shell.

// The schema lives on the URL (?schema=shiori), same rule as db/prisma.ts, so the CLI and the app agree.
export const schemaFromUrl = (url: string | undefined): string => {
  if (!url) return "shiori";
  try {
    return new URL(url).searchParams.get("schema") ?? "shiori";
  } catch {
    return "shiori";
  }
};

// Number of reverse proxies in front of the app (hops). Unset or invalid means none.
export const parseTrustProxy = (raw: string | undefined): number | undefined => {
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

export const DEFAULT_REDIS_URL = "redis://127.0.0.1:6379";

// The keys settingsFrom() reads (module/settings.ts), copied out of the environment into ctx.config.
// CONFORMANCE_PROBE is a test-only switch (see Backend/.env.example): it is passed on, never set by the shell.
const MODULE_KEYS = [
  "CRYPTO_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_CONNECT_REDIRECT_URI",
  "AI_SERVICE_URL",
  "AI_REPLY_TIMEOUT_MS",
  "CONFORMANCE_PROBE",
] as const;

export interface StandaloneEnv {
  /** What the module may read (ctx.config). */
  config: Record<string, string | undefined>;
  port: number;
  sessionSecret: string | undefined;
  trustProxy: number | undefined;
  databaseUrl: string;
  schema: string;
  redisUrl: string;
}

export function readEnv(env: NodeJS.ProcessEnv = process.env): StandaloneEnv {
  const config: Record<string, string | undefined> = {};
  for (const key of MODULE_KEYS) config[key] = env[key];
  const databaseUrl = env.DATABASE_URL ?? "";
  const port = Number(env.PORT || "3000");
  return {
    config,
    port: Number.isInteger(port) && port >= 0 ? port : 3000,
    sessionSecret: env.SESSION_SECRET,
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    databaseUrl,
    schema: schemaFromUrl(databaseUrl),
    redisUrl: env.REDIS_URL?.trim() || DEFAULT_REDIS_URL,
  };
}
