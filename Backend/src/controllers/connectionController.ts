import { Request, Response, NextFunction } from "express";
import { listConnections, removeConnection } from "../services/connectionService";
import type { AuthRequest } from "../types/express";
import { NOT_FOUND_BODY, OwnedConnectionRequest } from "../middlewares/ownedConnection";

export const list = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json(await listConnections(req.user!.id));
  } catch (err) {
    next(err);
  }
};

export const remove = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const connection = (req as OwnedConnectionRequest).ownedConnection;
    const done = await removeConnection((req as AuthRequest).user!.id, connection.id);
    if (!done) return res.status(404).json(NOT_FOUND_BODY);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
};
