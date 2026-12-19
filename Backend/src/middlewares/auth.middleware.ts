import { RequestHandler } from "express";
import { isUuid } from "../types/ids";
import { getAccountView } from "../services/authService";
import type { AuthRequest } from "../types/express";

const destroySession = (req: AuthRequest) =>
  new Promise<void>((resolve) => {
    if (!req.session) return resolve();
    req.session.destroy(() => resolve());
  });

// Builds the guard. `body` is what a 401 returns (/auth/me answers `{ user: null }`).
export const makeRequireAuth =
  (body: unknown = { message: "Unauthorized" }): RequestHandler =>
  async (req: AuthRequest, res, next) => {
    try {
      const accountId = req.session?.accountId;
      if (!isUuid(accountId)) return res.status(401).json(body);

      const view = await getAccountView(accountId);
      if (!view) {
        // The account was deleted: this session must not survive it.
        await destroySession(req);
        return res.status(401).json(body);
      }

      req.user = { id: view.id, workspaceId: view.workspaceId, email: view.email, displayName: view.displayName, plan: view.plan };
      next();
    } catch (err) {
      next(err);
    }
  };

export const requireAuth = makeRequireAuth();
