// Startup check, called by `startStandalone` (never at import, so tests that import the app are
// unaffected). Reports every problem in one error and never includes a value.

const NEEDED = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_LOGIN_REDIRECT_URI",
  "GOOGLE_CONNECT_REDIRECT_URI",
  "CRYPTO_SECRET",
  "DATABASE_URL",
] as const;

const NEEDED_IN_PRODUCTION = ["SESSION_SECRET", "FRONTEND_URL"] as const;

const RENAMED = [
  ["GOOGLE_REDIRECT_URI", "GOOGLE_LOGIN_REDIRECT_URI"],
  ["GMAIL_REDIRECT_URI", "GOOGLE_CONNECT_REDIRECT_URI"],
] as const;

// Names keys only, never values: safe to print as is.
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const isSet = (env: NodeJS.ProcessEnv, name: string) => !!env[name]?.trim();

export const validateConfig = (env: NodeJS.ProcessEnv = process.env): void => {
  const problems: string[] = [];

  const missing: string[] = [...NEEDED];
  if (env.NODE_ENV === "production") missing.push(...NEEDED_IN_PRODUCTION);
  const absent = missing.filter((name) => !isSet(env, name));
  if (absent.length) problems.push(`missing: ${absent.join(", ")}`);

  if (isSet(env, "CRYPTO_SECRET") && Buffer.byteLength(env.CRYPTO_SECRET!) !== 32) {
    problems.push("CRYPTO_SECRET must be exactly 32 bytes");
  }

  const stale = RENAMED.filter(([oldName, newName]) => isSet(env, oldName) && !isSet(env, newName));
  if (stale.length) {
    problems.push(
      `${stale.map(([o]) => o).join(" / ")} renamed to GOOGLE_LOGIN_REDIRECT_URI / GOOGLE_CONNECT_REDIRECT_URI`,
    );
  }

  if (problems.length) {
    throw new ConfigError(`Invalid configuration (${problems.join("; ")}). See Backend/.env.example.`);
  }
};
