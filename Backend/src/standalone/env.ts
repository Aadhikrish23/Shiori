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

// Optional "Sign in with Hina" (standalone only). All three keys or none; a partial set is a startup error that names
// the missing keys and never prints a value.
const HINA_KEYS = ["HINA_URL", "HINA_CLIENT_ID", "HINA_REDIRECT_URI"] as const;

export interface HinaSignInConfig {
  /** Hina's public address, trailing slashes trimmed. */
  url: string;
  clientId: string;
  /** Must match the client registered in Hina (HINA_OAUTH_CLIENTS) exactly. */
  redirectUri: string;
}

const parseHttpUrl = (raw: string): URL | null => {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
};

const isLoopback = (host: string): boolean => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

export function readHinaConfig(env: NodeJS.ProcessEnv): HinaSignInConfig | undefined {
  const value = (key: (typeof HINA_KEYS)[number]) => env[key]?.trim() || undefined;
  const missing = HINA_KEYS.filter((key) => value(key) === undefined);
  if (missing.length === HINA_KEYS.length) return undefined;
  if (missing.length > 0) {
    throw new Error(`Sign in with Hina is only partly configured; set the missing key(s) or remove the others: ${missing.join(", ")}`);
  }
  const url = parseHttpUrl(value("HINA_URL")!);
  if (!url) throw new Error("HINA_URL must be an http(s) URL");
  // Codes, tokens and the keys that verify them travel to and from this address.
  if (url.protocol === "http:" && !isLoopback(url.hostname)) {
    throw new Error("HINA_URL must be https (http only on localhost, 127.0.0.1 or [::1])");
  }
  const redirect = parseHttpUrl(value("HINA_REDIRECT_URI")!);
  if (!redirect) throw new Error("HINA_REDIRECT_URI must be an http(s) URL");
  if (redirect.protocol === "http:" && !isLoopback(redirect.hostname)) {
    throw new Error("HINA_REDIRECT_URI must be https (http only on localhost, 127.0.0.1 or [::1])");
  }
  return { url: value("HINA_URL")!.replace(/\/+$/, ""), clientId: value("HINA_CLIENT_ID")!, redirectUri: value("HINA_REDIRECT_URI")! };
}

export interface StandaloneEnv {
  /** What the module may read (ctx.config). */
  config: Record<string, string | undefined>;
  port: number;
  sessionSecret: string | undefined;
  trustProxy: number | undefined;
  databaseUrl: string;
  schema: string;
  redisUrl: string;
  /** Present only when HINA_URL, HINA_CLIENT_ID and HINA_REDIRECT_URI are all set. */
  hina?: HinaSignInConfig;
}

export function readEnv(env: NodeJS.ProcessEnv = process.env): StandaloneEnv {
  const config: Record<string, string | undefined> = {};
  for (const key of MODULE_KEYS) config[key] = env[key];
  const databaseUrl = env.DATABASE_URL ?? "";
  const port = Number(env.PORT || "3000");
  const hina = readHinaConfig(env);
  return {
    config,
    port: Number.isInteger(port) && port >= 0 ? port : 3000,
    sessionSecret: env.SESSION_SECRET,
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    databaseUrl,
    schema: schemaFromUrl(databaseUrl),
    redisUrl: env.REDIS_URL?.trim() || DEFAULT_REDIS_URL,
    ...(hina ? { hina } : {}),
  };
}
