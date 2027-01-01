import type { FilesApi } from "./contract";
import type { ShioriSettings } from "./settings";

// The Google app Shiori signs in to Gmail with. It is either configured (the host's settings, which win) or uploaded
// inside Shiori as the JSON file Google hands out, and kept in Shiori's files folder. Hina has no role that means "runs
// this server", so the first account to upload is recorded and only it can replace or remove the file.

const FILE = "keys/google-app.json";

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export interface GoogleAppStatus {
  configured: boolean;
  source: "config" | "file" | "none";
  canChange: boolean;
}

export interface GoogleAppStore {
  status(userId: string): GoogleAppStatus;
  /** False when this account may not change the app. */
  save(userId: string, app: GoogleClient): Promise<boolean>;
  remove(userId: string): Promise<boolean>;
}

// Only a "web application" client can send the browser back to Hina's address.
export function parseGoogleClientFile(text: string): (GoogleClient & { redirectUris: string[] }) | null {
  let web: Record<string, unknown> | undefined;
  try {
    web = (JSON.parse(text) as { web?: Record<string, unknown> } | null)?.web;
  } catch {
    return null;
  }
  const { client_id: clientId, client_secret: clientSecret, redirect_uris: uris } = web ?? {};
  if (typeof clientId !== "string" || !clientId.endsWith(".apps.googleusercontent.com")) return null;
  if (typeof clientSecret !== "string" || !clientSecret) return null;
  const redirectUris = Array.isArray(uris) ? uris.filter((u): u is string => typeof u === "string") : [];
  return { clientId, clientSecret, redirectUris };
}

type Stored = GoogleClient & { uploadedBy: string };

// Null for a file that was cut short or edited by hand: Shiori then asks for the Google file again instead of not starting.
const readStored = (bytes: Uint8Array): Stored | null => {
  try {
    const s = JSON.parse(Buffer.from(bytes).toString()) as Partial<Stored> | null;
    const whole = [s?.clientId, s?.clientSecret, s?.uploadedBy].every((v) => typeof v === "string" && v !== "");
    return whole ? (s as Stored) : null;
  } catch {
    return null;
  }
};

// Writes what it loads into `settings`, where every Gmail caller already looks.
export async function openGoogleApp(
  files: FilesApi,
  settings: Pick<ShioriSettings, "googleClientId" | "googleClientSecret">,
  onDamaged: () => void = () => {},
): Promise<GoogleAppStore> {
  const fromConfig = !!settings.googleClientId;
  let stored: Stored | null = null;

  const apply = (next: Stored | null) => {
    stored = next;
    settings.googleClientId = next?.clientId;
    settings.googleClientSecret = next?.clientSecret;
  };
  if (!fromConfig) {
    const bytes = await files.get(FILE);
    if (bytes) {
      const read = readStored(bytes);
      if (read) apply(read);
      else onDamaged();
    }
  }

  const mayChange = (userId: string) => !fromConfig && (!stored || stored.uploadedBy === userId);
  // One change at a time, so two first uploads cannot both be the first.
  let queue: Promise<unknown> = Promise.resolve();
  const change = (userId: string, work: () => Promise<void>): Promise<boolean> => {
    const run = queue.then(async () => {
      if (!mayChange(userId)) return false;
      await work();
      return true;
    });
    queue = run.catch(() => {});
    return run;
  };

  return {
    status: (userId) => ({
      configured: !!settings.googleClientId,
      source: fromConfig ? "config" : stored ? "file" : "none",
      canChange: mayChange(userId),
    }),
    save: (userId, { clientId, clientSecret }) =>
      change(userId, async () => {
        const next: Stored = { clientId, clientSecret, uploadedBy: userId };
        await files.put(FILE, Buffer.from(JSON.stringify(next)));
        apply(next);
      }),
    remove: (userId) =>
      change(userId, async () => {
        await files.delete(FILE);
        apply(null);
      }),
  };
}
