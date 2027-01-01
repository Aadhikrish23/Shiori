import API from "./api";

// Everything that touches messages and jobs. Every call is about one mailbox (a connection) or about a list of them;
// `connectionIds` left out (or empty) means "all of the account's mailboxes", which is what the backend does by default.

export type EmailAction = "needs_action" | "waiting" | "info" | "noise";
export type EmailType = "primary" | "update" | "alert" | "promotion";

/** One row of GET /email/list (Backend emailServices.getEmailList). `messageId` is an alias of `externalId`. */
export interface EmailListItem {
  id: string;
  connectionId: string;
  connection: { id: string; address: string; provider: string };
  externalId: string;
  messageId: string;
  subject: string;
  from: string;
  snippet: string;
  category: string;
  type: EmailType;
  action: EmailAction;
  confidence: number;
  isArchived: boolean;
  isImportant: boolean;
  processedAt: string;
  receivedAt: string | null;
}

export interface Pagination {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface EmailPage {
  data: EmailListItem[];
  pagination: Pagination;
}

/** GET /email/:connectionId/:id. */
export interface EmailDetail {
  messageId: string;
  connectionId: string;
  subject: string;
  from: string;
  body: string;
  snippet: string;
  /** Whether this mailbox's provider can save a reply as a draft. */
  canDraft: boolean;
  /** The draft already saved for this message, if any (so "Draft saved" survives closing the drawer). */
  replyDraft: { savedIn: string; savedAt: string; openUrl: string | null } | null;
}

export interface Stats {
  totalProcessed: number;
  processedToday: number;
  lastProcessedAt: string | null;
  lastRunAt: string | null;
  lastManualRunAt: string | null;
  lastActivityAt: string | null;
  lastActivityCount: number;
}

export interface Dashboard {
  totalProcessed: number;
  processedToday: number;
  labels: Array<{ category: string | null; count: number }>;
  activeLabels: number;
}

export interface Overview {
  totalEmailsFetched: number;
  totalProcessed: number;
  totalUnprocessed: number;
  /** Mailboxes that need a reconnect: they count nothing in the totals. */
  skipped: string[];
}

export interface ListParams {
  connectionIds?: string[];
  page?: number;
  limit?: number;
  label?: string;
  action?: EmailAction;
  type?: EmailType;
  isArchived?: boolean;
  isImportant?: boolean;
  /** Only what has not been archived. */
  inInbox?: boolean;
}

/** `connectionIds` as the backend reads it from a URL: one comma-separated value. Nothing at all means every mailbox. */
const idsParam = (ids?: string[]) => (ids && ids.length > 0 ? { connectionIds: ids.join(",") } : {});

const enc = encodeURIComponent;

export const getStats = async (connectionIds?: string[]): Promise<Stats> => {
  const res = await API.get<Stats>("/email/stats", { params: idsParam(connectionIds) });
  return res.data;
};

export const getDashboard = async (connectionIds?: string[]): Promise<Dashboard> => {
  const res = await API.get<Dashboard>("/email/dashboard", { params: idsParam(connectionIds) });
  return res.data;
};

export const getOverview = async (connectionIds?: string[]): Promise<Overview> => {
  const res = await API.get<Overview>("/email/overview", { params: idsParam(connectionIds) });
  return res.data;
};

export const getEmailList = async ({ connectionIds, ...rest }: ListParams): Promise<EmailPage> => {
  const params: Record<string, string | number | boolean> = {};
  if (connectionIds && connectionIds.length > 0) params.connectionIds = connectionIds.join(",");
  for (const [key, value] of Object.entries(rest)) if (value !== undefined && value !== "") params[key] = value;
  const res = await API.get<EmailPage>("/email/list", { params });
  return res.data;
};

export const getSingleEmail = async (connectionId: string, id: string): Promise<EmailDetail> => {
  const res = await API.get<EmailDetail>(`/email/${enc(connectionId)}/${enc(id)}`);
  return res.data;
};

export const markImportant = async (connectionId: string, id: string): Promise<void> => {
  await API.post(`/email/${enc(connectionId)}/${enc(id)}/mark-important`);
};

export const unmarkImportant = async (connectionId: string, id: string): Promise<void> => {
  await API.post(`/email/${enc(connectionId)}/${enc(id)}/unmark-important`);
};

export const archiveEmail = async (connectionId: string, id: string): Promise<void> => {
  await API.post(`/email/${enc(connectionId)}/${enc(id)}/archive`);
};

export const unarchiveEmail = async (connectionId: string, id: string): Promise<void> => {
  await API.post(`/email/${enc(connectionId)}/${enc(id)}/unarchive`);
};

/** Archives the unarchived noise of the chosen mailboxes (all of them when none are named). */
export const archiveall = async (connectionIds?: string[]): Promise<{ archived: number; skipped: number }> => {
  const res = await API.post<{ archived: number; skipped: number }>("/email/archiveall", connectionIds && connectionIds.length > 0 ? { connectionIds } : {});
  return res.data;
};

// ---------- processing ----------

export interface StartedJobs {
  message: string;
  jobs: Array<{ connectionId: string; jobId: string | null }>;
  /** Mailboxes that were passed over because they need a reconnect. */
  skipped: string[];
}

/** `connectionIds` are at most 20; the backend refuses more with a 400. */
/**
 * `connectionIds` left out means every mailbox of the account (the backend caps a named list at 20 but not this).
 */
export const processEmails = async (connectionIds?: string[]): Promise<StartedJobs> => {
  const res = await API.post<StartedJobs>("/email/process-user", connectionIds ? { connectionIds } : {});
  return res.data;
};

export const processCustom = async (data: { startDate: string; endDate: string; includeProcessed: boolean; connectionIds?: string[] }): Promise<StartedJobs> => {
  const res = await API.post<StartedJobs>("/email/process-custom", data);
  return res.data;
};

export const processBulk = async (data: { includeProcessed: boolean; connectionIds?: string[] }): Promise<StartedJobs> => {
  const res = await API.post<StartedJobs>("/email/process-bulk", data);
  return res.data;
};

/** BullMQ's own state names, plus "idle" when the job is gone. */
export interface JobStatus {
  connectionId: string;
  status: string;
  progress: number;
  /** Where the worker is, when the backend's queue keeps it: "fetching" then "processing", with the counts so far. Absent otherwise. */
  stage?: string;
  fetched?: number;
  processed?: number;
}

/** The latest job of each of the account's mailboxes that has one (finished ones too). */
export const getJobStatus = async (): Promise<JobStatus[]> => {
  const res = await API.get<{ jobs: JobStatus[] }>("/email/job-status");
  return res.data.jobs;
};

/** Removes a job that has not started. A job a worker already holds answers 409. */
export const cancelJob = async (connectionId: string): Promise<void> => {
  await API.post("/email/cancel-job", { connectionId });
};
