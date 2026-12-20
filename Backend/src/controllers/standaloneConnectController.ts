import { Request, Response, NextFunction } from "express";
import { config } from "../config";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";
import { completeGoogleConnect, startGoogleConnect } from "../services/connectionService";
import type { AuthRequest } from "../types/express";
import { NOT_FOUND_BODY, OwnedConnectionRequest } from "../middlewares/ownedConnection";

// Standalone only: the browser-session Google connect flow (redirect to Google and back) and the reconnect route.
// Kept apart from connectionController so the module Hina loads never reaches the session or the standalone config.

// Redirect targets come from config and fixed keys only, never from the request.
const settingsPage = (key: "connected" | "error", value: string) =>
  `${config.frontendUrl}/settings?${key}=${encodeURIComponent(value)}`;

const saveSession = (req: Request) =>
  new Promise<void>((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

// Puts the state in the session and returns the Google URL, or null when the reconnect target is not owned.
const begin = async (req: Request, reconnectId?: string): Promise<string | null> => {
  const accountId = (req as AuthRequest).user!.id;
  const started = await startGoogleConnect(accountId, reconnectId);
  if (!started) return null;
  req.session.connectState = started.connectState;
  await saveSession(req);
  return started.url;
};

export const googleStart = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const url = await begin(req);
    res.redirect(url!);
  } catch (err) {
    next(err);
  }
};

export const reconnect = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const url = await begin(req, (req as OwnedConnectionRequest).ownedConnection.id);
    if (!url) return res.status(404).json(NOT_FOUND_BODY);
    res.json({ url });
  } catch (err) {
    next(err);
  }
};

export const googleCallback = async (req: Request, res: Response) => {
  try {
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const state = typeof req.query.state === "string" ? req.query.state : "";
    // One-time on every path: a state that has been presented is gone, valid or not.
    const expected = req.session?.connectState;
    if (req.session) delete req.session.connectState;

    const result = await completeGoogleConnect((req as AuthRequest).user!.id, code, state, expected);
    if ("error" in result) return res.redirect(settingsPage("error", result.error));
    res.redirect(settingsPage("connected", result.connectionId));
  } catch (err) {
    // Name and code only: Prisma messages can embed query arguments.
    log().error("mailbox connect failed", errorFields(err));
    res.redirect(settingsPage("error", "google_failed"));
  }
};
