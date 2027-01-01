import { runtime } from "../module/runtime";
import { ProblemError } from "../module/contract";

const PAGE = "/app/shiori/connect/google";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Where Google sends the person back: the configured address, else the shell page of the address their browser is on.
// Null when that is not a bare https origin (or http on this machine). Google itself refuses any address that is not
// registered on the Google app, so a made-up origin gets nowhere.
export function redirectUriFor(origin: unknown): string | null {
  const configured = runtime().settings.googleConnectRedirectUri;
  if (configured) return configured;
  if (typeof origin !== "string" || origin.length > 300) return null;
  try {
    const url = new URL(origin);
    if (url.origin !== origin) return null;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) return null;
    return url.origin + PAGE;
  } catch {
    return null;
  }
}

export const isGoogleNotSetUp = (err: unknown): boolean => err instanceof ProblemError && err.code === "google_not_set_up";

export function assertGoogleSetUp(): void {
  const { googleClientId, googleClientSecret } = runtime().settings;
  if (!googleClientId || !googleClientSecret) {
    throw new ProblemError(409, "google_not_set_up", "Google is not set up yet. Add the Google app in Shiori's settings.");
  }
}
