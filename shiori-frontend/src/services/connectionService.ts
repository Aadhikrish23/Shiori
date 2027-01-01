import axios from "axios";
import API from "./api";

/** What GET /connections returns for one mailbox (Backend connectionService.toConnectionView). No tokens. */
export type ConnectionStatus = "active" | "needs_reconnect";

export interface ScheduleView {
  enabled: boolean;
  type: "interval" | "daily";
  intervalMinutes: number;
  dailyInterval: number;
  dailyTime: string;
  lastScheduledRunAt: string | null;
  lastManualRunAt: string | null;
  lastProcessedAt: string | null;
  lastProcessedCount: number;
  isRunning: boolean;
  runningType: string | null;
}

export interface Connection {
  id: string;
  provider: string;
  address: string;
  status: ConnectionStatus;
  schedule: ScheduleView;
  isRunning: boolean;
  lastProcessedAt: string | null;
}

export const listConnections = async (): Promise<Connection[]> => {
  const res = await API.get<Connection[]>("/connections");
  return res.data;
};

/** Asks the backend for the Google consent URL of this mailbox; the page then navigates to it. */
export const reconnectConnection = async (id: string): Promise<string> => {
  const res = await API.post<{ url: string }>(`/connections/${encodeURIComponent(id)}/reconnect`);
  return res.data.url;
};

/** Revokes access at Google and deletes the mailbox and its data (204). */
export const removeConnection = async (id: string): Promise<void> => {
  await API.delete(`/connections/${encodeURIComponent(id)}`);
};

/**
 * Asks the backend for the Google consent URL without a session (Hina): POST /connections/google/link, with the mailbox to
 * reconnect when there is one. The page then navigates to the URL. The body is always an object (never empty), so the
 * request carries its JSON content type through the host's fetcher.
 */
export const startConnect = async (reconnectId?: string): Promise<string> => {
  const origin = window.location.origin;
  const res = await API.post<{ url: string }>("/connections/google/link", reconnectId === undefined ? { origin } : { reconnectId, origin });
  return res.data.url;
};

/** Whether the Google app is there (Hina only; standalone has it in its environment). Never carries the secret. */
export interface GoogleSetupStatus {
  configured: boolean;
  source: "config" | "file" | "none";
  canChange: boolean;
  redirectUri: string | null;
}

export const getGoogleSetup = async (): Promise<GoogleSetupStatus> => {
  const res = await API.get<GoogleSetupStatus>("/setup/google", { params: { origin: window.location.origin } });
  return res.data;
};

export const uploadGoogleApp = async (file: string): Promise<{ redirectListed: boolean }> => {
  const res = await API.put<{ redirectListed: boolean }>("/setup/google", { file, origin: window.location.origin });
  return res.data;
};

export const removeGoogleApp = async (): Promise<void> => {
  await API.delete("/setup/google");
};

/** Why finishing a connect failed: one of the backend's ConnectError codes (see features/connections/connectErrors.ts), `google_failed` when there is no answer. */
export class ConnectError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`The mailbox could not be connected (${code})`);
    this.name = "ConnectError";
    this.code = code;
  }
}

/** Posts what Google sent back (POST /connections/google/complete). Rejects with a ConnectError carrying the backend's `code`. */
export const completeConnect = async (code: string, state: string): Promise<{ connectionId: string }> => {
  try {
    const res = await API.post<{ connectionId: string }>("/connections/google/complete", { code, state });
    return res.data;
  } catch (err) {
    const body = axios.isAxiosError(err) ? (err.response?.data as { code?: unknown } | undefined) : undefined;
    throw new ConnectError(typeof body?.code === "string" && body.code ? body.code : "google_failed");
  }
};
