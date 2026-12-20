import { NextFunction, Response } from "express";
import { getEmailQueue } from "../queue/emailQueue";
import * as connectionRepo from "../repositories/connectionRepo";
import { NOT_FOUND_BODY } from "../middlewares/ownedConnection";
import { AuthRequest } from "../types/express";

// The state of the latest job of each of the caller's connections that has one.
export const getJobStatus = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const connections = await connectionRepo.listByAccount(req.user!.id);
    const queue = getEmailQueue();

    const jobs = await Promise.all(
      connections
        .filter((c) => c.currentJobId)
        .map(async (c) => {
          const job = await queue.getJob(c.currentJobId!);
          if (!job) return { connectionId: c.id, status: "idle", progress: 0 };
          return {
            connectionId: c.id,
            status: await job.getState(),
            progress: job.progress ?? 0, // 🔥 IMPORTANT
            ...(job.detail ?? {}), // stage / fetched / processed, only from a queue that keeps them
          };
        }),
    );

    res.json({ jobs });
  } catch (err) {
    next(err);
  }
};

export const cancelJob = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const connectionId = req.body?.connectionId;
    const connection =
      typeof connectionId === "string"
        ? await connectionRepo.findOwned(req.user!.id, connectionId)
        : null;
    if (!connection) return res.status(404).json(NOT_FOUND_BODY);

    if (!connection.currentJobId) {
      return res.status(400).json({ message: "No active job" });
    }

    const job = await getEmailQueue().getJob(connection.currentJobId);

    if (job) {
      try {
        await job.remove();
      } catch {
        // BullMQ refuses to remove a job a worker holds.
        return res.status(409).json({ message: "Job is already running and cannot be cancelled" });
      }
    }

    await connectionRepo.setCurrentJobId(connection.id, null);

    res.json({ message: "Job cancelled" });
  } catch (err) {
    next(err);
  }
};
