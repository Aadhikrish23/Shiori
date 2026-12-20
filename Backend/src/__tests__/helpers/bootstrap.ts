// Preloaded by `npm test` (--require): binds the module's database seam to the dev database and the module's runtime
// (settings, logger, clock) from the environment, for every test process.
import { bindStandaloneDb } from "../../standalone/bindStandaloneDb";
import { bindDb } from "../../module/db";
import { bindRuntime } from "../../module/runtime";
import { consoleLogger } from "../../standalone/logger";
import { settingsFrom } from "../../module/settings";

export const bound = bindStandaloneDb();

// CI sets all of these. A developer machine whose .env predates the rename (GMAIL_* / GOOGLE_REDIRECT_URI) may lack the
// Google ones; the tests stub Google, so inert placeholders keep them running. CRYPTO_SECRET has no fallback.
const env = process.env;
const bootRuntime = () => ({
  settings: settingsFrom({
    CRYPTO_SECRET: env.CRYPTO_SECRET,
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID || "test-client-id",
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET || "test-client-secret",
    GOOGLE_CONNECT_REDIRECT_URI: env.GOOGLE_CONNECT_REDIRECT_URI || "http://localhost:3000/api/connections/google/callback",
    AI_SERVICE_URL: env.AI_SERVICE_URL,
    AI_REPLY_TIMEOUT_MS: env.AI_REPLY_TIMEOUT_MS,
  }),
  logger: consoleLogger,
  now: () => new Date(),
  random: Math.random,
});
bindRuntime(bootRuntime());

// Puts the seams back the way this file left them, for a test that bound its own (createModule / startStandalone unbind
// them on shutdown).
export const rebindBootstrap = (): void => {
  bindDb(bound);
  bindRuntime(bootRuntime());
};
