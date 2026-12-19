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
