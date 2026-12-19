import { RequestHandler } from "express";
import * as connectionRepo from "../repositories/connectionRepo";
import type { Connection } from "../repositories/connectionRepo";
import type { AuthRequest } from "../types/express";

export type OwnedConnectionRequest = AuthRequest & { ownedConnection: Connection };

// One answer for "does not exist", "belongs to someone else" and "malformed id", so a caller can
// never tell the three apart. Every route that takes a connection id uses this body.
export const NOT_FOUND_BODY = { message: "Not found" } as const;

// (Not `req.connection`: Node already defines that as an alias of the socket.)
// Loads `req.ownedConnection` for the signed-in account from `:connectionId` (or `:id`).
// Mount it after requireAuth.
export const loadOwnedConnection: RequestHandler = async (req, res, next) => {
  try {
    const accountId = (req as AuthRequest).user?.id;
    const raw = req.params.connectionId ?? req.params.id;
    const id = typeof raw === "string" ? raw : "";
    const connection = accountId ? await connectionRepo.findOwned(accountId, id) : null;
    if (!connection) return res.status(404).json(NOT_FOUND_BODY);
    (req as OwnedConnectionRequest).ownedConnection = connection;
    next();
  } catch (err) {
    next(err);
  }
};
