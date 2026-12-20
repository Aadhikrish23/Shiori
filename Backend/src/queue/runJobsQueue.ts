import { randomUUID } from "node:crypto";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";
import * as runJobRepo from "../repositories/runJobRepo";
import type { RunJob } from "../repositories/runJobRepo";
import { workspaceOfConnection } from "../repositories/workspace";
import type { EmailQueue, QueueAddOptions, QueueJob } from "./emailQueue";
import type { RunState } from "../generated/prisma/enums";

// The EmailQueue over the `run_jobs` table. The database holds the status the UI polls (state, stage, fetched, processed);
// the dispatcher only triggers execution (inside Hina: the host's ctx.jobs, with the ids below as its payload).

export interface Dispatcher {
  enqueue(name: string, payload: unknown): Promise<void>;
}

// What a run keeps from the job's data: ids, the job type, the time window and a flag. Nothing else is stored, so mail text,
// tokens and addresses cannot end up in the table even if a caller passes them in.
const KEPT = ["connectionId", "accountId", "jobType", "traceId", "startTime", "endTime", "includeProcessed"] as const;
const parametersOf = (data: Record<string, unknown>) => {
  const kept: Record<string, unknown> = {};
  for (const key of KEPT) if (data[key] !== undefined) kept[key] = data[key];
  return JSON.parse(JSON.stringify(kept)); // dates become ISO strings, like a job that went through Redis
};

// BullMQ names -> run states (a waiting run with a priority reads as "prioritized", like in BullMQ).
const STATES_OF: Record<string, RunState> = {
  waiting: "waiting",
  prioritized: "waiting",
  delayed: "waiting",
  paused: "waiting",
  active: "active",
  completed: "completed",
  failed: "failed",
};
// "delayed" and "paused" do not exist here: a run is never parked.
const NEVER = new Set(["delayed", "paused"]);

const bullState = (row: RunJob): string => (row.state === "waiting" && row.priority != null ? "prioritized" : row.state);

const toJob = (row: RunJob): QueueJob => ({
  id: row.jobKey,
  data: row.payload,
  getState: async () => bullState(row),
  remove: async () => {
    if (await runJobRepo.removeWaiting(row.jobKey)) return;
    // A run a worker holds cannot be removed (BullMQ says the same); a finished one is history and stays.
    const now = await runJobRepo.find(row.jobKey);
    if (now?.state === "active") throw new Error("Job is locked");
  },
  detail: {
    ...(row.stage ? { stage: row.stage } : {}),
    fetched: row.fetched,
    processed: row.processed,
  },
});

export class RunJobsQueue implements EmailQueue {
  constructor(private readonly dispatcher: Dispatcher) {}

  async add(name: string, data: any, opts: QueueAddOptions = {}): Promise<{ id?: string }> {
    const connectionId: string = data?.connectionId;
    const workspaceId = await workspaceOfConnection(connectionId);
    const jobKey = opts.jobId ?? randomUUID();
    const priority = opts.priority ?? null;

    const { row, created } = await runJobRepo.create(connectionId, workspaceId, {
      jobKey,
      kind: typeof data?.jobType === "string" ? data.jobType : name,
      priority,
      payload: parametersOf(data ?? {}),
    });
    // The same key again is the same run: it was enqueued the first time.
    if (!created) return { id: row.jobKey };

    try {
      await this.dispatcher.enqueue(name, { jobKey, connectionId, workspaceId, priority });
    } catch (e) {
      // Nothing will ever run it: do not leave a waiting run that blocks the connection.
      await runJobRepo.removeWaiting(jobKey).catch((err) => log().error("could not undo a run", errorFields(err)));
      throw e;
    }
    return { id: jobKey };
  }

  async getJob(id: string): Promise<QueueJob | null> {
    const row = await runJobRepo.find(id);
    return row ? toJob(row) : null;
  }

  async getJobs(types: string[]): Promise<QueueJob[]> {
    const asked = new Set(types.filter((t) => !NEVER.has(t)));
    const states = [...new Set([...asked].map((t) => STATES_OF[t]).filter((s): s is RunState => !!s))];
    const rows = await runJobRepo.listByStates(states);
    return rows.filter((r) => asked.has(bullState(r))).map(toJob);
  }
}
