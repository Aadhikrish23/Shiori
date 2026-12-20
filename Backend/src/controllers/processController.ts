import { NextFunction, Response } from "express";
import { getEmailQueue, LIVE_STATES } from "../queue/emailQueue";
import * as connectionRepo from "../repositories/connectionRepo";
import type { Connection } from "../repositories/connectionRepo";
import { NOT_FOUND_BODY } from "../middlewares/ownedConnection";
import { AuthRequest } from "../types/express";

const NO_MAILBOX = { message: "No connected mailbox" } as const;

const MAX_CONNECTION_IDS = 20;

type Target = { connections: Connection[]; skipped: string[] } | { status: number; body: object };

// The connections a process request applies to: the ones named in `connectionIds` (every one must be
// the caller's, else the same 404 as anywhere), or all of the account's active ones. Mailboxes that
// need a reconnect are never queued (the job could only fail); they are reported as `skipped`.
const resolveTargets = async (req: AuthRequest): Promise<Target> => {
  const accountId = req.user!.id;
  const requested = req.body?.connectionIds;

  let chosen: Connection[];
  if (requested === undefined) {
    chosen = await connectionRepo.listByAccount(accountId);
  } else {
    if (!Array.isArray(requested) || requested.some((id) => typeof id !== "string")) {
      return { status: 400, body: { message: "connectionIds must be a list of ids" } };
    }
    if (requested.length > MAX_CONNECTION_IDS) {
      return { status: 400, body: { message: `At most ${MAX_CONNECTION_IDS} connections at a time` } };
    }
    const unique = [...new Set<string>(requested.map((id: string) => id.toLowerCase()))];
    const owned = await Promise.all(unique.map((id) => connectionRepo.findOwned(accountId, id)));
    if (owned.some((c) => !c)) return { status: 404, body: NOT_FOUND_BODY };
    chosen = owned as Connection[];
  }

  const connections = chosen.filter((c) => c.status === "active");
  const skipped = chosen.filter((c) => c.status !== "active").map((c) => c.id);
  if (!connections.length) {
    // Say which mailboxes were passed over, so the caller can offer "Reconnect".
    return { status: 400, body: skipped.length ? { ...NO_MAILBOX, skipped } : NO_MAILBOX };
  }
  return { connections, skipped };
};

const jobTypeOf = (req: AuthRequest) => (req.user?.plan === "premium" ? "premium" : "free");

// One job per connection; each connection remembers its job id.
const enqueueAll = async (
  connections: Connection[],
  accountId: string,
  build: (c: Connection) => { data: Record<string, unknown>; jobId: string; priority?: number },
) => {
  const queue = getEmailQueue();
  const jobs: { connectionId: string; jobId: string | null }[] = [];
  for (const c of connections) {
    const { data, jobId, priority } = build(c);
    const job = await queue.add(
      "process-user-emails",
      { connectionId: c.id, accountId, ...data },
      { jobId, ...(priority ? { priority } : {}) },
    );
    await connectionRepo.setCurrentJobId(c.id, job.id ?? null);
    jobs.push({ connectionId: c.id, jobId: job.id ?? null });
  }
  return jobs;
};

// 🔥 PROCESS DEFAULT (manual trigger)
export const processUserEmails = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const accountId = req.user!.id;
    const target = await resolveTargets(req);
    if (!("connections" in target)) return res.status(target.status).json(target.body);

    const jobs = await enqueueAll(target.connections, accountId, (c) => ({
      data: { jobType: jobTypeOf(req), traceId: `trace-${c.id}-${Date.now()}` },
      jobId: `manual-${c.id}-${Date.now()}`,
    }));
    res.json({ message: "User job added", jobs, skipped: target.skipped });
  } catch (err) {
    next(err);
  }
};

// 🔥 PROCESS CUSTOM RANGE
export const processCustomRange = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const accountId = req.user!.id;
    const { startDate, endDate, includeProcessed = false } = req.body ?? {};

    if (!startDate || !endDate) {
      return res.status(400).json({ message: "Missing required fields" });
    }

    const startTime = new Date(startDate);
    const endTime = new Date(endDate);
    if (Number.isNaN(startTime.getTime()) || Number.isNaN(endTime.getTime()) || startTime > endTime) {
      return res.status(400).json({ message: "Invalid date range" });
    }

    const target = await resolveTargets(req);
    if (!("connections" in target)) return res.status(target.status).json(target.body);

    const jobs = await enqueueAll(target.connections, accountId, (c) => ({
      data: {
        startTime,
        endTime,
        includeProcessed: includeProcessed === true,
        jobType: jobTypeOf(req),
        traceId: `trace-${c.id}-${Date.now()}`,
      },
      jobId: `manual-${c.id}-${Date.now()}`,
      priority: 2,
    }));
    res.json({ message: "Custom processing job added", jobs, skipped: target.skipped });
  } catch (err) {
    next(err);
  }
};

// 🔥 PROCESS BULK (one running bulk job per connection)
export const processBulkEmails = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const accountId = req.user!.id;
    const { includeProcessed = false } = req.body ?? {};

    const target = await resolveTargets(req);
    if (!("connections" in target)) return res.status(target.status).json(target.body);

    // 🔥 CHECK ACTIVE BULK JOBS: refuse the whole request, nothing is queued
    const ids = new Set(target.connections.map((c) => c.id));
    const live = await getEmailQueue().getJobs(LIVE_STATES);
    const bulkRunning = live.some(
      (job) => job.data?.jobType === "bulk" && ids.has(job.data.connectionId),
    );
    if (bulkRunning) {
      return res.status(400).json({ message: "Bulk processing already running. Try later." });
    }

    const jobs = await enqueueAll(target.connections, accountId, (c) => ({
      data: {
        includeProcessed: includeProcessed === true,
        jobType: "bulk", // 🔥 THIS IS THE KEY
        traceId: `trace-${c.id}-${Date.now()}`,
      },
      jobId: `bulk-${c.id}-${Date.now()}`,
      priority: 5, // 🔥 LOW priority
    }));
    res.json({ message: "Bulk processing started", jobs, skipped: target.skipped });
  } catch (err) {
    next(err);
  }
};
