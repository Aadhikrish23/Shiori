import { NextFunction, Response } from "express";
import * as labelService from "../services/labelService";
import { NOT_FOUND_BODY } from "../middlewares/ownedConnection";
import { AuthRequest } from "../types/express";

// Labels belong to the account; req.user.id is the accountId (set by requireAuth).

export const getLabels = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json(await labelService.getLabels(req.user!.id));
  } catch (err) {
    next(err);
  }
};

export const createLabelController = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { name, tags } = req.body;
    const description = await labelService.describeLabel({ name, tags });
    res.json(await labelService.createLabel(req.user!.id, name, tags, description));
  } catch (err) {
    next(err);
  }
};

export const updateLabelController = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const { name, tags } = req.body;
    if (!id || typeof id !== "string") {
      return res.status(400).json({ message: "Invalid ID" });
    }
    // A label that is not the account's is a 404 before any AI call is paid for.
    if (!(await labelService.findOwnedLabel(req.user!.id, id))) {
      return res.status(404).json(NOT_FOUND_BODY);
    }
    const description = await labelService.describeLabel({ name, tags });
    const updated = await labelService.updateLabel(req.user!.id, id, name, tags, description);
    if (!updated) return res.status(404).json(NOT_FOUND_BODY);
    res.json(updated);
  } catch (err) {
    next(err);
  }
};

export const deleteLabelController = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!id || typeof id !== "string") {
      return res.status(400).json({ message: "Invalid ID" });
    }
    await labelService.deleteLabel(req.user!.id, id);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

// Switch a label off or on for one connection. The label and the connection must both be the
// account's; anything else is the same 404 as everywhere.
export const setLabelOptOutController = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id, connectionId } = req.params;
    const optedOut = req.body?.optedOut;
    if (typeof optedOut !== "boolean") {
      return res.status(400).json({ message: "optedOut must be true or false" });
    }
    const done = await labelService.setLabelOptOut(
      req.user!.id,
      String(id),
      String(connectionId),
      optedOut,
    );
    if (!done) return res.status(404).json(NOT_FOUND_BODY);
    res.json({ labelId: id, connectionId, optedOut });
  } catch (err) {
    next(err);
  }
};
