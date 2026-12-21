// Standalone only: the two browser hops of "Sign in with Hina". Hina's tokens are used once, to learn who the person is,
// then revoked and dropped: nothing of them is stored or logged.
import crypto from "crypto";
import { NextFunction, Request, Response } from "express";
import { config } from "../config";
import { HinaTakenError, loginWithHina } from "../services/hinaLogin";
import { authorizeUrl, createHinaVerifier, createPkce, exchangeCode, randomState, revokeTokens } from "../standalone/hinaAuth";
import type { HinaSignInConfig } from "../standalone/env";
import { consoleLogger } from "../standalone/logger";
import { startSession } from "./authController";

// How long a person may take on Hina's screen.
const PENDING_TTL_MS = 10 * 60 * 1000;
// The copied helper has no timeout of its own.
const EXCHANGE_TIMEOUT_MS = 10 * 1000;

const within = <T>(ms: number, work: Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("Hina did not answer"), { name: "HinaTimeout" })), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

const sameState = (given: string, expected: string) =>
  given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));

export const createHinaAuthController = (hina: HinaSignInConfig) => {
  const verifier = createHinaVerifier({ hinaUrl: hina.url });

  const start = (req: Request, res: Response, next: NextFunction) => {
    const pkce = createPkce();
    const state = randomState();
    // `link=1` attaches Hina to the account that is signed in now; without a session it is an ordinary sign-in.
    const linkAccountId = req.query.link === "1" ? req.session.accountId : undefined;
    req.session.hina = { state, verifier: pkce.verifier, startedAt: Date.now(), linkAccountId };
    req.session.save((err) => {
      if (err) return next(err);
      res.redirect(authorizeUrl({ hinaUrl: hina.url, clientId: hina.clientId, redirectUri: hina.redirectUri, challenge: pkce.challenge, state }));
    });
  };

  const callback = async (req: Request, res: Response) => {
    // One-time on every path: whatever is presented, the pending sign-in is gone.
    const pending = req.session?.hina;
    if (req.session) delete req.session.hina;
    const linkAccountId = pending?.linkAccountId;
    // A link can only report on the settings page while the same account is still signed in.
    const linking = !!linkAccountId && req.session?.accountId === linkAccountId;
    const settings = (outcome: "linked" | "taken" | "failed") => res.redirect(`${config.frontendUrl}/settings?hina=${outcome}`);
    const fail = () => {
      res.locals.authFailed = true; // counts against the login rate limit although the answer is a redirect
      if (linking) return settings("failed");
      res.redirect(`${config.frontendUrl}/auth/login?error=hina`);
    };

    try {
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      if (!code || !pending || !sameState(state, pending.state) || Date.now() - pending.startedAt > PENDING_TTL_MS) return fail();
      if (linkAccountId && !linking) return fail();

      const tokens = await within(
        EXCHANGE_TIMEOUT_MS,
        exchangeCode({ hinaUrl: hina.url, clientId: hina.clientId, redirectUri: hina.redirectUri, code, verifier: pending.verifier }),
      );
      // Not awaited: a slow or failing revoke must not hold up or break the sign-in.
      void revokeTokens({ hinaUrl: hina.url, refreshToken: tokens.refreshToken }).catch(() => {});
      const who = await verifier.verify(tokens.accessToken);
      if (!who) throw Object.assign(new Error("token refused"), { name: "HinaTokenRefused" });

      if (linking) {
        await loginWithHina(who.userId, { accountId: linkAccountId! });
        return settings("linked");
      }
      const account = await loginWithHina(who.userId);
      await startSession(req, account.id);
      res.redirect(`${config.frontendUrl}/dashboard`);
    } catch (err) {
      if (err instanceof HinaTakenError) {
        res.locals.authFailed = true;
        return settings("taken");
      }
      // The class name only: a message could carry what Hina sent.
      consoleLogger.error("Hina sign-in failed", { error: (err as Error)?.name ?? "Error" });
      fail();
    }
  };

  return { start, callback };
};
