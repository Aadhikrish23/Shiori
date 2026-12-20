import type { RequestHandler } from "express";
import { config } from "../config";

// The one browser origin allowed to call this API.
export const frontendOrigin = (): string => {
  try {
    return new URL(config.frontendUrl).origin;
  } catch {
    return config.frontendUrl;
  }
};

// A request with no Origin (curl, server to server, same-origin GETs) passes; one that names another
// origin does not.
export const isAllowedOrigin = (origin: string | undefined): boolean =>
  origin === undefined || origin === frontendOrigin();

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// CSRF defence in depth on top of SameSite=Lax: a state-changing request from another origin is refused.
export const requireSameOrigin: RequestHandler = (req, res, next) => {
  if (STATE_CHANGING.has(req.method) && !isAllowedOrigin(req.headers.origin)) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  next();
};
