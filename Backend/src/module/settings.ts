// Everything the module graph needs from its environment, read from a plain key -> value map. The host passes its
// own config; standalone passes process.env from the one file allowed to read it. Nothing here touches process.env.

export interface ShioriSettings {
  cryptoSecret: string; // 32 bytes (AES-256 key for the stored Gmail tokens)
  // Unset until a Google app is configured or uploaded (module/googleApp.ts).
  googleClientId?: string;
  googleClientSecret?: string;
  // Unset means: the address the browser is on (services/googleRedirect.ts).
  googleConnectRedirectUri?: string;
  aiServiceUrl?: string;
  aiReplyTimeoutMs: number; // default 45000
  conformanceProbe: boolean; // default false
}

// The message names keys, never values.
export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

// The module fills CRYPTO_SECRET in before this is called (module/cryptoSecret.ts).
const REQUIRED = ["CRYPTO_SECRET"] as const;
const GOOGLE_APP = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const;

const DEFAULT_AI_REPLY_TIMEOUT_MS = 45000;

const text = (v: string | undefined): string | undefined => (v !== undefined && v.trim() !== "" ? v : undefined);

export function settingsFrom(values: Readonly<Record<string, string | undefined>>): ShioriSettings {
  const missing = REQUIRED.filter((key) => text(values[key]) === undefined);
  const google = GOOGLE_APP.filter((key) => text(values[key]) === undefined);
  // Half a Google app is a mistake to report, not a reason to ask for the file.
  const absent = google.length === 1 ? [...missing, ...google] : missing;
  if (absent.length) throw new SettingsError(`Missing settings: ${absent.join(", ")}`);

  const cryptoSecret = values.CRYPTO_SECRET as string;
  if (Buffer.byteLength(cryptoSecret) !== 32) throw new SettingsError("CRYPTO_SECRET must be exactly 32 bytes");

  // A value that is not a positive number means "use the default".
  const timeout = Number(values.AI_REPLY_TIMEOUT_MS);
  const probe = text(values.CONFORMANCE_PROBE)?.trim().toLowerCase();

  return {
    cryptoSecret,
    googleClientId: text(values.GOOGLE_CLIENT_ID),
    googleClientSecret: text(values.GOOGLE_CLIENT_SECRET),
    googleConnectRedirectUri: text(values.GOOGLE_CONNECT_REDIRECT_URI),
    aiServiceUrl: text(values.AI_SERVICE_URL),
    aiReplyTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_AI_REPLY_TIMEOUT_MS,
    conformanceProbe: probe === "true" || probe === "1",
  };
}
