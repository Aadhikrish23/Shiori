import { NextFunction, Request, Response } from "express";
import * as emailService from "../services/emailServices";
import * as emailRepo from "../repositories/processedEmailRepo";
import {
  archiveEmail,
  getFullEmail,
  getGmailClient,
  starEmail,
  unArchiveEmail,
  unStarEmail,
} from "../services/gmailService";
import { AuthRequest } from "../types/express";

// 🔥 STATS
export const getEmailStatsController = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const stats = await emailService.getStats(userId);

    res.json(stats);
  } catch (err) {
    next(err);
  }
};

export const getDashboardController = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const data = await emailService.getDashboard(userId);

    res.json(data);
  } catch (err) {
    next(err);
  }
};
export const getEmailListController = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }
    const result = await emailService.getEmailList(userId, req.query);

    res.json(result);
  } catch (err) {
    next(err);
  }
};
export const getEmailOverviewController = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }
    const data = await emailService.getEmailOverview(userId);

    res.json(data);
  } catch (err) {
    next(err);
  }
};
export const getSingleEmailController = async (
  req: AuthRequest,
  res: Response,
) => {
  try {
    const userId = req.user?.id;
    const messageId = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;
    if (!userId || !messageId) {
      return res.status(400).json({ message: "Invalid request" });
    }

    const email = await getFullEmail(userId, messageId);

    res.json(email);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to fetch email" });
  }
};
export const markImportantController = async (
  req: AuthRequest,
  res: Response,
) => {
  const userId = req.user?.id;
  const messageId = Array.isArray(req.params.id)
    ? req.params.id[0]
    : req.params.id;
  if (!userId) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }
  await starEmail(userId, messageId);

  await emailRepo.setAction(userId, messageId, "needs_action");

  res.json({ success: true });
};
export const archiveController = async (req: AuthRequest, res: Response) => {
  const userId = req.user?.id;
  const messageId = Array.isArray(req.params.id)
    ? req.params.id[0]
    : req.params.id;
  if (!userId) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }
  await archiveEmail(userId, messageId);

  await emailRepo.setAction(userId, messageId, "noise");

  res.json({ success: true });
};

export const unarchiveController = async (req: AuthRequest, res: Response) => {
  const userId = req.user?.id;
  const messageId = Array.isArray(req.params.id)
    ? req.params.id[0]
    : req.params.id;
  if (!userId) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }
  await unArchiveEmail(userId, messageId);

  await emailRepo.setAction(userId, messageId, "info");

  res.json({ success: true });
};
export const unmarkImportantController = async (
  req: AuthRequest,
  res: Response,
) => {
  const userId = req.user?.id;
  const messageId = Array.isArray(req.params.id)
    ? req.params.id[0]
    : req.params.id;
  if (!userId) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }
  await unStarEmail(userId, messageId);

  await emailRepo.setAction(userId, messageId, "info");

  res.json({ success: true });
};

export const archiveNoise = async (req: AuthRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }
  const count = await emailService.archiveNoiseEmails(userId);

  res.json({
    success: true,
    archived: count,
  });
};
