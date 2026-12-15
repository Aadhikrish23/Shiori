import { RequestHandler } from "express";
import { isUuid } from "../types/ids";

export const requireAuth: RequestHandler = (req: any, res, next) => {
  try {
    const sessionUser = (req.session as any)?.user;

    if (!sessionUser || !isUuid(sessionUser.id)) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    req.user = {
      id: String(sessionUser.id),
      email: sessionUser.email,
      plan: sessionUser.plan || "free",
      
    };

    next();
  } catch (err) {
    console.error("attachUser error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
};
