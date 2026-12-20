// Everything the module graph needs from its environment, read from a plain key -> value map. The host passes its
// own config; standalone passes process.env from the one file allowed to read it. Nothing here touches process.env.

export interface ShioriSettings {
  cryptoSecret: string; // 32 bytes (AES-256 key for the stored Gmail tokens)
  googleClientId: string;
  googleClientSecret: string;
  googleConnectRedirectUri: string;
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

const REQUIRED = ["CRYPTO_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_CONNECT_REDIRECT_URI"] as const;

const DEFAULT_AI_REPLY_TIMEOUT_MS = 45000;

const text = (v: string | undefined): string | undefined => (v !== undefined && v.trim() !== "" ? v : undefined);

export function settingsFrom(values: Readonly<Record<string, string | undefined>>): ShioriSettings {
  const missing = REQUIRED.filter((key) => text(values[key]) === undefined);
  if (missing.length) throw new SettingsError(`Missing settings: ${missing.join(", ")}`);

  const cryptoSecret = values.CRYPTO_SECRET as string;
  if (Buffer.byteLength(cryptoSecret) !== 32) throw new SettingsError("CRYPTO_SECRET must be exactly 32 bytes");

  // A value that is not a positive number means "use the default".
  const timeout = Number(values.AI_REPLY_TIMEOUT_MS);
  const probe = text(values.CONFORMANCE_PROBE)?.trim().toLowerCase();

  return {
    cryptoSecret,
    googleClientId: values.GOOGLE_CLIENT_ID as string,
    googleClientSecret: values.GOOGLE_CLIENT_SECRET as string,
    googleConnectRedirectUri: values.GOOGLE_CONNECT_REDIRECT_URI as string,
    aiServiceUrl: text(values.AI_SERVICE_URL),
    aiReplyTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_AI_REPLY_TIMEOUT_MS,
    conformanceProbe: probe === "true" || probe === "1",
  };
}
