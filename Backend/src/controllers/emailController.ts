import { NextFunction, Request, Response } from "express";
import * as emailService from "../services/emailServices";
import * as messageService from "../services/messageService";
import * as processedMessageRepo from "../repositories/processedMessageRepo";
import { UnknownConnection } from "../services/connectionScope";
import { BadFilter } from "../services/emailServices";
import { NoArchivedRecord } from "../services/messageService";
import { DraftNotSupported, MessageNotFound, NoReplyAddress, ReconnectRequired } from "../services/providers";
import * as replyService from "../services/replyService";
import { BadReplyInput } from "../services/replyService";
import { AiBadAnswer, AiRejected, AiUnavailable, isCanceled } from "../services/aiErrors";
import {
  NOT_FOUND_BODY,
  type OwnedConnectionRequest,
} from "../middlewares/ownedConnection";
import { AuthRequest } from "../types/express";
import { log } from "../module/runtime";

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
  const provider = await messageService.getProvider(connectionId);
  const message = await provider.getMessage(messageId);
  const { canDraft, replyDraft } = await replyService.draftState(
    (req as unknown as OwnedConnectionRequest).ownedConnection,
    provider,
    messageId,
  );
  res.json({
    messageId,
    connectionId,
    subject: message.subject,
    from: message.from,
    body: message.body,
    snippet: message.snippet,
    canDraft,
    replyDraft,
  });
});

// ---- reply suggestions: the text comes back, nothing is saved (suggest) / the person's own text is saved as a
// draft, nothing is ever sent (save). Nothing from the email is logged, in success or in failure. ----

const MAX_EXTERNAL_ID = 512;

type ReplyHandler = (req: AuthRequest, res: Response, signal: AbortSignal) => Promise<unknown>;

// The error answers of the reply routes. Every body is fixed text plus a code: no upstream message, no email text.
// Anything not listed is one plain 500 and one log line with the error's class name only (never the error
// object or its message, which may hold text from the email or from the model).
const handleReply =
  (fn: ReplyHandler) => async (req: Request, res: Response, next: NextFunction) => {
    // The browser closing the page or pressing Cancel aborts the AI request.
    const ctl = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) ctl.abort();
    });
    try {
      const { messageId } = target(req);
      if (messageId.length > MAX_EXTERNAL_ID) return res.status(404).json(NOT_FOUND_BODY);
      await fn(req as AuthRequest, res, ctl.signal);
    } catch (err) {
      if (ctl.signal.aborted || isCanceled(err)) return; // nobody is waiting for an answer
      if (res.headersSent) return next(err);
      if (err instanceof UnknownConnection || err instanceof MessageNotFound) {
        res.status(404).json(NOT_FOUND_BODY);
      } else if (err instanceof ReconnectRequired) {
        res.status(409).json({ message: "Reconnect required", code: "needs_reconnect" });
      } else if (err instanceof BadReplyInput) {
        res.status(400).json({ message: err.message, code: "bad_request" });
      } else if (err instanceof DraftNotSupported) {
        res.status(422).json({ message: "This mailbox cannot save reply drafts.", code: "draft_not_supported" });
      } else if (err instanceof NoReplyAddress) {
        res.status(422).json({ message: "This message has no address to reply to.", code: "no_reply_address" });
      } else if (err instanceof AiUnavailable) {
        res.status(503).json({ message: "The reply assistant is not available right now.", code: "ai_unavailable" });
      } else if (err instanceof AiBadAnswer) {
        res.status(502).json({ message: "The reply assistant gave no usable answer.", code: "ai_bad_answer" });
      } else {
        // AiRejected (the AI service refused our request: our bug), a tone the service refused, a database or
        // mailbox failure: all the same plain 500.
        log().error("reply request failed", {
          errorName: (err as Error)?.name ?? "Error",
          ...(err instanceof AiRejected ? { status: err.status } : {}),
        });
        res.status(500).json({ message: "Something went wrong" });
      }
    }
  };

const ownedOf = (req: Request) => (req as unknown as OwnedConnectionRequest).ownedConnection;

// 200 { suggestion: { subject, body }, canDraft }. Nothing is stored.
export const suggestReplyController = handleReply(async (req, res, signal) => {
  const connection = ownedOf(req);
  const { messageId } = target(req);
  const tone = await replyService.toneOf(connection, messageId, (req.body as { tone?: unknown } | undefined)?.tone);
  res.json(await replyService.suggest(connection, messageId, tone, signal));
});

// 200 { draft: { savedIn, savedAt, openUrl, to, updated } }. Only the text goes up: the subject, address and thread
// come from the original message.
export const saveReplyDraftController = handleReply(async (req, res) => {
  const connection = ownedOf(req);
  const { messageId } = target(req);
  const saved = await replyService.saveDraft(connection, messageId, (req.body as { body?: unknown } | undefined)?.body);
  res.json({
    draft: {
      savedIn: saved.savedIn,
      savedAt: saved.savedAt.toISOString(),
      openUrl: saved.openUrl,
      to: saved.to,
      updated: saved.updated,
    },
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
