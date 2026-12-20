import { prisma } from "../module/db";
import { runtime } from "../module/runtime";
import type { Prisma, RunJob } from "../generated/prisma/client";
import type { RunState } from "../generated/prisma/enums";
import { isUuid } from "../types/ids";
import { OwnerNotFound, validIds, workspaceOfConnection } from "./workspace";

export type { RunJob };

// One row per run of the mail job. This is the state the UI polls, in both modes: the queue (BullMQ in standalone, the
// host's job runner inside Hina) only triggers execution. Ids, counters and a stage name only, never mail text.

const isUniqueViolation = (e: unknown) =>
  (e as { code?: string })?.code === "P2002" || /Unique constraint/i.test((e as Error)?.message ?? "");

// Creates the run, or returns the one that already has this key (`created: false`): the same key twice is one run.
export async function create(
  connectionId: string,
  workspaceId: string,
  run: { jobKey: string; kind: string; priority?: number | null; payload: Prisma.InputJsonValue },
): Promise<{ row: RunJob; created: boolean }> {
  // The foreign key to the connection is checked without row-level security, so a workspace id alone would let a row of one
  // workspace point at another's connection: the connection must be visible here and carry this workspace id.
  if ((await workspaceOfConnection(connectionId)) !== workspaceId) throw new OwnerNotFound("connection");
  try {
    const row = await prisma.runJob.create({
      data: { workspaceId, connectionId, jobKey: run.jobKey, kind: run.kind, priority: run.priority ?? null, payload: run.payload },
    });
    return { row, created: true };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const row = await prisma.runJob.findFirst({ where: { workspaceId, jobKey: run.jobKey } });
    if (!row) throw e;
    return { row, created: false };
  }
}

// Takes a waiting run: one UPDATE ... WHERE state = 'waiting', so of any number of workers racing for the same key exactly one
// sees a row change. null = not claimed (someone else did, or it is gone). The workspace is part of the key (it is unique
// per workspace), so a payload that names another workspace cannot take this one's run, with or without row-level security.
export async function claim(jobKey: string, workspaceId: string): Promise<RunJob | null> {
  const { count } = await prisma.runJob.updateMany({
    where: { jobKey, workspaceId, state: "waiting" },
    data: { state: "active", attempts: { increment: 1 }, startedAt: runtime().now() },
  });
  return count === 1 ? prisma.runJob.findFirst({ where: { jobKey, workspaceId } }) : null;
}

// Updates the connection's active run (and bumps updated_at: the heartbeat a stale-run check reads). A connection with no
// active run, or one this workspace cannot see, changes nothing.
export async function progress(
  connectionId: string,
  patch: { stage?: string; fetched?: number; processed?: number },
): Promise<void> {
  if (!isUuid(connectionId)) return;
  const data: Prisma.RunJobUpdateManyMutationInput = { updatedAt: runtime().now() };
  if (patch.stage !== undefined) data.stage = patch.stage;
  if (patch.fetched !== undefined) data.fetched = patch.fetched;
  if (patch.processed !== undefined) data.processed = patch.processed;
  await prisma.runJob.updateMany({ where: { connectionId, state: "active" }, data });
}

// Ends an active run. A run that is not active (waiting, or already finished) is left as it is.
export async function finish(jobKey: string, state: "completed" | "failed", errorCode?: string): Promise<void> {
  await prisma.runJob.updateMany({
    where: { jobKey, state: "active" },
    data: { state, errorCode: errorCode ?? null },
  });
}

// Gives an active run back (active -> waiting), for a retry or after the worker disappeared.
export async function requeue(jobKey: string): Promise<void> {
  await prisma.runJob.updateMany({ where: { jobKey, state: "active" }, data: { state: "waiting" } });
}

// Gives a stale run back (active -> waiting) only if its heartbeat is still older than `before`: a heartbeat that arrived
// since it was listed wins. true = it went back to waiting.
export async function requeueStale(jobKey: string, workspaceId: string, before: Date): Promise<boolean> {
  const { count } = await prisma.runJob.updateMany({
    where: { jobKey, workspaceId, state: "active", updatedAt: { lt: before } },
    data: { state: "waiting", updatedAt: runtime().now() },
  });
  return count === 1;
}

// Ends a stale run as failed, under the same condition as `requeueStale`. true = it was failed.
export async function failStale(jobKey: string, workspaceId: string, before: Date, errorCode: string): Promise<boolean> {
  const { count } = await prisma.runJob.updateMany({
    where: { jobKey, workspaceId, state: "active", updatedAt: { lt: before } },
    data: { state: "failed", errorCode, updatedAt: runtime().now() },
  });
  return count === 1;
}

// Waiting runs nobody has touched since `before`: their delivery was probably lost (the host's queue lives in memory).
export const staleWaiting = (before: Date): Promise<RunJob[]> =>
  prisma.runJob.findMany({ where: { state: "waiting", updatedAt: { lt: before } }, orderBy: { updatedAt: "asc" } });

// Marks a waiting run as just re-delivered (bumps updated_at), so of several reapers only one re-delivers it and the next
// pass leaves it alone. true = this caller won.
export async function touchWaiting(jobKey: string, workspaceId: string, before: Date): Promise<boolean> {
  const { count } = await prisma.runJob.updateMany({
    where: { jobKey, workspaceId, state: "waiting", updatedAt: { lt: before } },
    data: { updatedAt: runtime().now() },
  });
  return count === 1;
}

export const find = (jobKey: string): Promise<RunJob | null> => prisma.runJob.findFirst({ where: { jobKey } });

// Runs in the given states, oldest first; `connectionIds` narrows them (an empty list matches nothing).
export async function listByStates(states: RunState[], connectionIds?: string[]): Promise<RunJob[]> {
  if (!states.length) return [];
  if (connectionIds) {
    const ids = validIds(connectionIds);
    if (!ids.length) return [];
    return prisma.runJob.findMany({
      where: { state: { in: states }, connectionId: { in: ids } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }
  return prisma.runJob.findMany({ where: { state: { in: states } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

// Removes a run that has not started. false = nothing was removed (started, finished or unknown).
export async function removeWaiting(jobKey: string): Promise<boolean> {
  const { count } = await prisma.runJob.deleteMany({ where: { jobKey, state: "waiting" } });
  return count > 0;
}

// Active runs with no heartbeat since `before`: their worker is probably gone.
export const staleActive = (before: Date): Promise<RunJob[]> =>
  prisma.runJob.findMany({ where: { state: "active", updatedAt: { lt: before } }, orderBy: { updatedAt: "asc" } });

// Keeps the newest `keep` finished runs of the connection (like BullMQ's removeOnComplete: 50); returns how many went.
export async function prune(connectionId: string, keep = 50): Promise<number> {
  if (!isUuid(connectionId)) return 0;
  const old = await prisma.runJob.findMany({
    where: { connectionId, state: { in: ["completed", "failed"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: Math.max(0, keep),
    select: { id: true },
  });
  if (!old.length) return 0;
  const { count } = await prisma.runJob.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
  return count;
}
