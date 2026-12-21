import type { RequestHandler } from "express";
import * as accountRepo from "../repositories/accountRepo";
import type { Account } from "../repositories/accountRepo";
import { isUuid } from "../types/ids";
import type { AuthRequest } from "../types/express";
import { ProblemError, type AuthInfo } from "./contract";
import { seedProbe } from "./probe";

export type GetAuth = (req: unknown) => AuthInfo;

// Creates the account row for the host's user on first sight (idempotent, also under concurrent first requests).
export async function ensureAccount(auth: AuthInfo): Promise<Account> {
  // Hina ids are uuids. Anything else is not an identity: refuse before the database sees it.
  if (!isUuid(auth?.userId) || !isUuid(auth?.workspaceId)) {
    throw new ProblemError(401, "unauthenticated", "The request carries no valid identity.");
  }
  try {
    const account = await accountRepo.ensure(auth.userId, auth.workspaceId);
    // Does nothing unless the conformance probe setting is on.
    await seedProbe(account);
    return account;
  } catch (e) {
    if (e instanceof accountRepo.AccountWorkspaceMismatch) {
      throw new ProblemError(403, "workspace_mismatch", "This account belongs to another workspace.");
    }
    throw e;
  }
}

// Inside Hina, identity comes from the host (ctx.auth.getAuth) and nothing else: not the session, body, query or headers.
export function createAuthenticated(getAuth: GetAuth): RequestHandler {
  return async (req, _res, next) => {
    try {
      const auth = getAuth(req);
      const account = await ensureAccount(auth);
      (req as AuthRequest).user = {
        id: account.id,
        workspaceId: account.workspaceId,
        email: null,
        // The host's name is for greetings only, so it is not copied to the row (which keeps migrated accounts' names).
        displayName: auth.displayName ?? account.displayName,
        plan: account.plan,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

// GET /api/me inside Hina (mounted behind createAuthenticated).
export const meHandler: RequestHandler = (req, res, next) => {
  const user = (req as AuthRequest).user;
  if (!user) return next(new ProblemError(401, "unauthenticated", "Sign in to continue."));
  res.json({ user });
};
