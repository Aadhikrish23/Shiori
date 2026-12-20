// Preloaded by `npm test` (--require): binds the module's database seam to the dev database and the module's runtime
// (settings, logger, clock) from the environment, for every test process.
import { bindStandaloneDb } from "../../standalone/bindStandaloneDb";
import { bindRuntime, type Logger } from "../../module/runtime";
import { settingsFrom } from "../../module/settings";

export const bound = bindStandaloneDb();

// The tiny console adapter (B2 moves it to standalone/logger.ts).
const consoleLogger = (base: Record<string, unknown> = {}): Logger => {
  const merge = (fields?: Record<string, unknown>) => ({ ...base, ...fields });
  return {
    info: (message, fields) => console.log(message, merge(fields)),
    warn: (message, fields) => console.warn(message, merge(fields)),
    error: (message, fields) => console.error(message, merge(fields)),
    child: (fields) => consoleLogger(merge(fields)),
  };
};

// CI sets all of these. A developer machine whose .env predates the rename (GMAIL_* / GOOGLE_REDIRECT_URI) may lack the
// Google ones; the tests stub Google, so inert placeholders keep them running. CRYPTO_SECRET has no fallback.
const env = process.env;
bindRuntime({
  settings: settingsFrom({
    CRYPTO_SECRET: env.CRYPTO_SECRET,
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID || "test-client-id",
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET || "test-client-secret",
    GOOGLE_CONNECT_REDIRECT_URI: env.GOOGLE_CONNECT_REDIRECT_URI || "http://localhost:3000/api/connections/google/callback",
    AI_SERVICE_URL: env.AI_SERVICE_URL,
    AI_REPLY_TIMEOUT_MS: env.AI_REPLY_TIMEOUT_MS,
  }),
  logger: consoleLogger(),
  now: () => new Date(),
  random: Math.random,
});
