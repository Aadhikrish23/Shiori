import { RequestHandler } from "express";
import { isUuid } from "../types/ids";
import { getAccountView } from "../services/authService";
import type { AuthRequest } from "../types/express";

const destroySession = (req: AuthRequest) =>
  new Promise<void>((resolve) => {
    if (!req.session) return resolve();
    req.session.destroy(() => resolve());
  });

export type RequireAuthOptions = {
  // Where a browser navigation (a request that prefers HTML over JSON) goes instead of getting the
  // JSON 401. XHR and fetch calls keep the 401.
  htmlRedirect?: () => string;
};

// Builds the guard. `body` is what a 401 returns (/auth/me answers `{ user: null }`).
export const makeRequireAuth = (
  body: unknown = { message: "Unauthorized" },
  { htmlRedirect }: RequireAuthOptions = {},
): RequestHandler => {
  const deny = (req: AuthRequest, res: Parameters<RequestHandler>[1]) =>
    htmlRedirect && req.method === "GET" && req.accepts(["json", "html"]) === "html"
      ? res.redirect(htmlRedirect())
      : res.status(401).json(body);

  return async (req: AuthRequest, res, next) => {
    try {
      const accountId = req.session?.accountId;
      if (!isUuid(accountId)) return deny(req, res);

      const view = await getAccountView(accountId);
      if (!view) {
        // The account was deleted: this session must not survive it.
        await destroySession(req);
        return deny(req, res);
      }

      req.user = { id: view.id, workspaceId: view.workspaceId, email: view.email, displayName: view.displayName, plan: view.plan };
      next();
    } catch (err) {
      next(err);
    }
  };
};

export const requireAuth = makeRequireAuth();
