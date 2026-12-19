import { NextFunction, Response } from "express";
import * as scheduleService from "../services/scheduleService";
import { NOT_FOUND_BODY, OwnedConnectionRequest } from "../middlewares/ownedConnection";

// Both handlers run after loadOwnedConnection, so the connection is the caller's.
export const saveSchedule = async (req: OwnedConnectionRequest, res: Response, next: NextFunction) => {
  try {
    const problem = scheduleService.validateSchedule(req.body);
    if (problem) return res.status(400).json({ message: problem });
    const saved = await scheduleService.saveSchedule(req.ownedConnection.id, req.body);
    if (!saved) return res.status(404).json(NOT_FOUND_BODY);
    res.json({ message: "Schedule saved" });
  } catch (err) {
    next(err);
  }
};

export const getSchedule = async (req: OwnedConnectionRequest, res: Response, next: NextFunction) => {
  try {
    const data = await scheduleService.getSchedule(req.ownedConnection.id);
    if (!data) return res.status(404).json(NOT_FOUND_BODY);
    res.json(data);
  } catch (err) {
    next(err);
  }
};
