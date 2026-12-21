import { NextFunction, Response } from "express";
import * as labelService from "../services/labelService";
import { NOT_FOUND_BODY } from "../middlewares/ownedConnection";
import { AuthRequest } from "../types/express";
import { isUniqueViolation } from "../repositories/identityRepo";
import { AiUnavailable } from "../services/aiErrors";

// Labels belong to the account; req.user.id is the accountId (set by requireAuth).

const DUPLICATE_BODY = { message: "A label with that name already exists" } as const;
// Creating or editing a label asks the AI service to write its description. With the service off or slow, nothing is saved.
const AI_UNAVAILABLE_BODY = { message: "The label assistant is not available right now.", code: "ai_unavailable" } as const;

const MAX_NAME = 60;
const MAX_TAGS = 30;
const MAX_TAG = 40;

// Checked before the AI call, which is slow and costs money. Returns the cleaned values or the 400 message.
const readLabelInput = (
  body: any,
): { name: string; tags: string[] } | { error: string } => {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name || name.length > MAX_NAME) {
    return { error: `name must be 1 to ${MAX_NAME} characters` };
  }
  const tags = body?.tags;
  if (!Array.isArray(tags) || tags.length > MAX_TAGS) {
    return { error: `tags must be a list of at most ${MAX_TAGS}` };
  }
  const cleaned = tags.map((t) => (typeof t === "string" ? t.trim() : ""));
  if (cleaned.some((t) => !t || t.length > MAX_TAG)) {
    return { error: `each tag must be 1 to ${MAX_TAG} characters` };
  }
  return { name, tags: cleaned };
};

export const getLabels = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json(await labelService.getLabels(req.user!.id));
  } catch (err) {
    next(err);
  }
};

export const createLabelController = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const input = readLabelInput(req.body);
    if ("error" in input) return res.status(400).json({ message: input.error });
    const { name, tags } = input;
    const description = await labelService.describeLabel({ name, tags });
    res.json(await labelService.createLabel(req.user!.id, name, tags, description));
  } catch (err) {
    // Names are stored lowercase and unique per account, so "Work" and "work" collide.
    if (err instanceof AiUnavailable) return res.status(503).json(AI_UNAVAILABLE_BODY);
    if (isUniqueViolation(err)) return res.status(409).json(DUPLICATE_BODY);
    next(err);
  }
};

export const updateLabelController = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!id || typeof id !== "string") {
      return res.status(400).json({ message: "Invalid ID" });
    }
    const input = readLabelInput(req.body);
    if ("error" in input) return res.status(400).json({ message: input.error });
    const { name, tags } = input;
    // A label that is not the account's is a 404 before any AI call is paid for.
    if (!(await labelService.findOwnedLabel(req.user!.id, id))) {
      return res.status(404).json(NOT_FOUND_BODY);
    }
    const description = await labelService.describeLabel({ name, tags });
    const updated = await labelService.updateLabel(req.user!.id, id, name, tags, description);
    if (!updated) return res.status(404).json(NOT_FOUND_BODY);
    res.json(updated);
  } catch (err) {
    if (err instanceof AiUnavailable) return res.status(503).json(AI_UNAVAILABLE_BODY);
    if (isUniqueViolation(err)) return res.status(409).json(DUPLICATE_BODY);
    next(err);
  }
};

export const deleteLabelController = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!id || typeof id !== "string") {
      return res.status(400).json({ message: "Invalid ID" });
    }
    const { count } = await labelService.deleteLabel(req.user!.id, id);
    if (count === 0) return res.status(404).json(NOT_FOUND_BODY);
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
