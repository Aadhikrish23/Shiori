import { create } from "zustand";
import type { JobStatus } from "../services/emailService";

/**
 * Where one mailbox's processing run stands, keyed by connection id (one job per connection).
 * It is fed by the process routes (started), by GET /email/job-status (on load and while a run is live) and by the
 * socket events `job-progress` and `job-complete`, which all carry `connectionId`.
 */
export type JobPhase = "waiting" | "active" | "completed" | "failed";

export interface JobState {
  phase: JobPhase;
  /** From the last `job-progress` event: "fetching" then "processing". */
  stage?: "fetching" | "processing";
  fetched?: number;
  processed?: number;
  /** The server's own 0 to 100 (job-status), used until an event brings the counts. */
  reported?: number;
}

export interface ProgressEvent {
  stage?: string;
  fetched?: number;
  processed?: number;
}

interface Store {
  jobs: Record<string, JobState>;

  /** The process routes accepted these mailboxes: each is queued. */
  startJobs: (connectionIds: string[]) => void;
  applyProgress: (connectionId: string, event: ProgressEvent) => void;
  /** `job-complete`; `failed` when it carried `error: true`. */
  finishJob: (connectionId: string, failed: boolean) => void;
  /** Takes the server's word for the jobs that are queued or running, and notices the ones that ended meanwhile. */
  syncJobs: (list: JobStatus[]) => void;
  clearJob: (connectionId: string) => void;
  clearFinished: () => void;
}

/** BullMQ states in which a job has not finished. */
const LIVE_STATES = ["waiting", "active", "delayed", "prioritized", "waiting-children"];

export const isLive = (job: JobState | undefined) => job?.phase === "waiting" || job?.phase === "active";

/** The stage order of a run: fetching comes first, then processing. */
const STAGE_ORDER = { fetching: 0, processing: 1 } as const;

/**
 * The counts job-status carries when the backend's queue keeps them (Hina has no socket, so this is how a hosted page learns
 * them). Nothing in the answer: nothing changes (the standalone page keeps what the socket told it). While the run is one this
 * store already follows, an answer computed a moment before a socket event never moves it backwards: the later stage and the
 * larger counts win. A run the store does not follow (nothing known, or the last one finished: this one started elsewhere)
 * takes the server's numbers as they are, so an earlier run's 50 of 50 never shows on a new run.
 */
const serverCounts = (item: JobStatus, known: JobState | undefined): Partial<JobState> => {
  const stage = item.stage === "fetching" || item.stage === "processing" ? item.stage : undefined;
  if (!stage) return {};
  const number = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : undefined);
  if (!isLive(known)) return { stage, fetched: number(item.fetched), processed: number(item.processed) };
  const behind = known?.stage !== undefined && STAGE_ORDER[known.stage] > STAGE_ORDER[stage];
  if (behind) return {};
  const max = (n: unknown, before: number | undefined) => (number(n) !== undefined ? Math.max(number(n)!, before ?? 0) : before);
  return { stage, fetched: max(item.fetched, known?.fetched), processed: max(item.processed, known?.processed) };
};

export const useEmailStore = create<Store>((set) => ({
  jobs: {},

  startJobs: (connectionIds) =>
    set((state) => {
      const jobs = { ...state.jobs };
      // A worker can be faster than the HTTP answer: counts that already arrived over the socket are not thrown away.
      for (const id of connectionIds) if (!isLive(jobs[id])) jobs[id] = { phase: "waiting" };
      return { jobs };
    }),

  applyProgress: (connectionId, event) =>
    set((state) => {
      const stage = event.stage === "fetching" || event.stage === "processing" ? event.stage : undefined;
      const previous = state.jobs[connectionId];
      return {
        jobs: {
          ...state.jobs,
          [connectionId]: {
            ...previous,
            phase: "active",
            stage: stage ?? previous?.stage,
            fetched: event.fetched ?? previous?.fetched,
            processed: event.processed ?? previous?.processed,
          },
        },
      };
    }),

  finishJob: (connectionId, failed) =>
    set((state) => ({
      jobs: { ...state.jobs, [connectionId]: { ...state.jobs[connectionId], phase: failed ? "failed" : "completed" } },
    })),

  syncJobs: (list) =>
    set((state) => {
      const jobs = { ...state.jobs };
      for (const item of list) {
        const known = jobs[item.connectionId];
        if (LIVE_STATES.includes(item.status)) {
          const active = item.status === "active";
          // An answer that carries the worker's stage (the hosted shape) can describe a run that is new to this store (the last one
          // here is finished): it must not inherit that run's counts. One without a stage (standalone: the socket brings the counts)
          // keeps what the store has, as it always did, so a late answer about an old run cannot pull a finished bar back.
          const hostedRun = item.stage === "fetching" || item.stage === "processing";
          const base = isLive(known) || !hostedRun ? known : { reported: undefined };
          jobs[item.connectionId] = {
            ...base,
            // Counts from the socket stay. A job the socket already showed running is not moved back to queued by a
            // job-status answer that was computed a moment earlier.
            phase: active || known?.phase === "active" ? "active" : "waiting",
            reported: item.progress > 0 ? item.progress : base?.reported,
            ...serverCounts(item, known),
          };
        } else if (isLive(known)) {
          if (item.status === "idle") delete jobs[item.connectionId];
          else jobs[item.connectionId] = { ...known, phase: item.status === "failed" ? "failed" : "completed" };
        }
      }
      return { jobs };
    }),

  clearJob: (connectionId) =>
    set((state) => {
      const jobs = { ...state.jobs };
      delete jobs[connectionId];
      return { jobs };
    }),

  clearFinished: () =>
    set((state) => ({ jobs: Object.fromEntries(Object.entries(state.jobs).filter(([, job]) => isLive(job))) })),
}));
