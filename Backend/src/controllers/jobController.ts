import { Request, Response } from "express";
import { emailQueue } from "../queue/emailQueue";
import * as profileRepo from "../repositories/profileRepo";
import { AuthRequest } from "../types/express";

export const getJobStatus = async (req: AuthRequest, res: Response) => {
  const userId = req.user?.id;
if (!userId) {
  res.status(401).json({ message: "Unauthorized" });
  return;
}
  const user = await profileRepo.findById(userId);

  if (!user?.currentJobId) {
    return res.json({ status: "idle", progress: 0 });
  }

  const job = await emailQueue.getJob(user.currentJobId);

  if (!job) {
    return res.json({ status: "idle", progress: 0 });
  }

  const state = await job.getState();
  console.log("JOB STATUS API:", {
  jobId: user.currentJobId,
  progress: job?.progress,
  state,
});

  return res.json({
    status: state,
    progress: job.progress ?? 0, // 🔥 IMPORTANT
  });
};
export const cancelJob = async (req: AuthRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) {
  res.status(401).json({ message: "Unauthorized" });
  return;
}

  const user = await profileRepo.findById(userId);

  if (!user?.currentJobId) {
    return res.status(400).json({ message: "No active job" });
  }

  const job = await emailQueue.getJob(user.currentJobId);

  if (job) {
    await job.remove();
  }

  await profileRepo.setCurrentJobId(userId, null);

  res.json({ message: "Job cancelled" });
};