import { NextFunction, Request, Response } from "express";
import * as emailService from "../services/emailServices";
import * as messageService from "../services/messageService";
import * as processedMessageRepo from "../repositories/processedMessageRepo";
import { UnknownConnection } from "../services/connectionScope";
import { BadFilter } from "../services/emailServices";
import { NoArchivedRecord } from "../services/messageService";
import { MessageNotFound, ReconnectRequired } from "../services/providers";
import {
  NOT_FOUND_BODY,
  type OwnedConnectionRequest,
} from "../middlewares/ownedConnection";
import { AuthRequest } from "../types/express";

type Handler = (req: AuthRequest, res: Response) => Promise<unknown>;

// Wraps a handler: a connection or message that is not there for the caller is the usual 404, a bad filter a 400, a mailbox whose grant is
// gone is a 409 the UI turns into "Reconnect", anything else goes to the error handler.
const handle =
  (fn: Handler) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req as AuthRequest, res);
    } catch (err) {
      if (
        err instanceof UnknownConnection ||
        err instanceof NoArchivedRecord ||
        err instanceof MessageNotFound
      ) {
        res.status(404).json(NOT_FOUND_BODY);
      } else if (err instanceof BadFilter) {
        res.status(400).json({ message: err.message });
      } else if (err instanceof ReconnectRequired) {
        res.status(409).json({ message: "Reconnect required", code: "needs_reconnect" });
      } else {
        next(err);
      }
    }
  };

// 🔥 STATS (merged over the chosen connections)
export const getEmailStatsController = handle(async (req, res) => {
  res.json(await emailService.getStats(req.user!.id, req.query.connectionIds));
});

export const getDashboardController = handle(async (req, res) => {
  res.json(await emailService.getDashboard(req.user!.id, req.query.connectionIds));
});

export const getEmailListController = handle(async (req, res) => {
  res.json(await emailService.getEmailList(req.user!.id, req.query));
});

export const getEmailOverviewController = handle(async (req, res) => {
  res.json(await emailService.getEmailOverview(req.user!.id, req.query.connectionIds));
});

// ---- one message of one connection (loadOwnedConnection has already checked the connection) ----

const target = (req: Request) => {
  const { id: connectionId } = (req as OwnedConnectionRequest).ownedConnection;
  const raw = req.params.id;
  return { connectionId, messageId: Array.isArray(raw) ? raw[0] : raw };
};

export const getSingleEmailController = handle(async (req, res) => {
  const { connectionId, messageId } = target(req);
  const message = await (await messageService.getProvider(connectionId)).getMessage(messageId);
  res.json({
    messageId,
    connectionId,
    subject: message.subject,
    from: message.from,
    body: message.body,
    snippet: message.snippet,
  });
});

export const markImportantController = handle(async (req, res) => {
  const { connectionId, messageId } = target(req);
  await messageService.star(connectionId, messageId);
  await processedMessageRepo.setAction(connectionId, messageId, "needs_action");
  res.json({ success: true });
});

export const unmarkImportantController = handle(async (req, res) => {
  const { connectionId, messageId } = target(req);
  await messageService.unstar(connectionId, messageId);
  await processedMessageRepo.setAction(connectionId, messageId, "info");
  res.json({ success: true });
});

export const archiveController = handle(async (req, res) => {
  const { connectionId, messageId } = target(req);
  await messageService.archive(connectionId, messageId);
  await processedMessageRepo.setAction(connectionId, messageId, "noise");
  res.json({ success: true });
});

export const unarchiveController = handle(async (req, res) => {
  const { connectionId, messageId } = target(req);
  await messageService.unarchive(connectionId, messageId);
  await processedMessageRepo.setAction(connectionId, messageId, "info");
  res.json({ success: true });
});

export const archiveNoise = handle(async (req, res) => {
  const { archived, skipped } = await emailService.archiveNoiseEmails(
    req.user!.id,
    req.body?.connectionIds,
  );
  res.json({ success: true, archived, skipped });
});
