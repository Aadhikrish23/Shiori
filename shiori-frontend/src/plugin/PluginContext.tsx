import { createContext } from "react";

/**
 * What the host (the Hina shell, or nothing at all when Shiori runs on its own) tells the app about where it lives.
 * The default value is the standalone app: every path, API call and theme target stays exactly as it was.
 */
export interface PluginEnv {
  /**
   * Where the app is mounted: "" when standalone, e.g. "/shiori" inside Hina. Prefixed to every in-app path by
   * useAppPath, so the host's router must NOT also use it as a basename.
   */
  basePath: string;
  /** "session": the browser carries a session cookie (standalone). "token": the host's `fetcher` adds the credentials. */
  mode: "session" | "token";
  /** How a mailbox is connected: "redirect" is the full-page trip to the backend (standalone); "link" is the host's link flow. */
  connect: "redirect" | "link";
  /** Origin and path prefix of the module's API when hosted; the app calls `${apiBaseUrl}/api`. Unset: the build-time URL. */
  apiBaseUrl?: string;
  /** The host's fetch (it adds the Hina auth header). Unset: the browser's own transport. */
  fetcher?: typeof fetch;
}

export const defaultPluginEnv: PluginEnv = { basePath: "", mode: "session", connect: "redirect" };

export const PluginContext = createContext<PluginEnv>(defaultPluginEnv);
