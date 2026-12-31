import type { Request, Response, NextFunction } from "express";
import type { AuthInfo } from "../module/contract";
import { completeLink, startLink } from "../services/connectLink";
import { assertGoogleSetUp, redirectUriFor } from "../services/googleRedirect";
import { NOT_FOUND_BODY } from "../middlewares/ownedConnection";
import { isUuid } from "../types/ids";
import type { AuthRequest } from "../types/express";

// The session-less Gmail connect routes (Hina has no session and no public route: the Google redirect lands on a shell
// page whose plugin posts { code, state } here). Settings come from the bound runtime; this file never reads config.

const MAX_FIELD_LENGTH = 2048;

// Identity is whatever the router's `authenticated` guard put on req.user, never the body.
const authOf = (req: Request): AuthInfo => {
  const user = (req as AuthRequest).user!;
  return { userId: user.id, workspaceId: user.workspaceId, roles: [] };
};

const bodyOf = (req: Request): Record<string, unknown> =>
  req.body && typeof req.body === "object" && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};

// A missing, mistyped or oversized field counts as empty; the connect then refuses it like any other bad value.
const text = (v: unknown): string => (typeof v === "string" && v.length <= MAX_FIELD_LENGTH ? v : "");

// The URL carries a state and the answer carries a connection id: neither may be cached.
const noStore = (res: Response) => res.set("Cache-Control", "no-store");

export const link = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { reconnectId, origin } = bodyOf(req);
    // Anything but a uuid (or no value at all) cannot be a connection of this caller: 404 like an unknown one.
    if (reconnectId !== undefined && !isUuid(reconnectId)) return res.status(404).json(NOT_FOUND_BODY);
    assertGoogleSetUp();
    const redirectUri = redirectUriFor(origin);
    if (!redirectUri) return res.status(400).json({ message: "Open Shiori over https to connect", code: "bad_origin" });
    const started = await startLink(authOf(req), reconnectId, redirectUri);
    if (!started) return res.status(404).json(NOT_FOUND_BODY);
    noStore(res).json({ url: started.url });
  } catch (err) {
    next(err);
  }
};

export const complete = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = bodyOf(req);
    assertGoogleSetUp();
    const result = await completeLink(authOf(req), text(body.code), text(body.state));
    if ("error" in result) {
      return noStore(res).status(400).json({ message: "Could not connect that mailbox", code: result.error });
    }
    noStore(res).json({ connectionId: result.connectionId });
  } catch (err) {
    // The error goes to the host's handler, which logs name and code only; nothing of the request is attached here.
    next(err);
  }
};
