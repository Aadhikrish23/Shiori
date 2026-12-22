// Standalone only: the two browser hops of "Sign in with Hina". Hina's tokens are used once, to learn who the person is,
// then revoked and dropped: nothing of them is stored or logged.
import crypto from "crypto";
import { NextFunction, Request, Response } from "express";
import { config } from "../config";
import { findHinaAccount, hinaLinkStatus, HinaTakenError, loginWithHina, unlinkHina } from "../services/hinaLogin";
import { getAccountView } from "../services/authService";
import type { AuthRequest } from "../types/express";
import { authorizeUrl, createHinaVerifier, createPkce, exchangeCode, randomState, revokeTokens } from "../standalone/hinaAuth";
import type { HinaSignInConfig } from "../standalone/env";
import { consoleLogger } from "../standalone/logger";
import { startSession } from "./authController";

// How long a person may take on Hina's screen.
const PENDING_TTL_MS = 10 * 60 * 1000;
// The copied helper has no timeout of its own.
const EXCHANGE_TIMEOUT_MS = 10 * 1000;

// `onLate` gets a result that arrives after the caller has given up.
const within = <T>(ms: number, work: Promise<T>, onLate: (result: T) => void): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(Object.assign(new Error("Hina did not answer"), { name: "HinaTimeout" }));
    }, ms);
    work
      .then((result) => (late ? onLate(result) : resolve(result)), reject)
      .finally(() => clearTimeout(timer));
  });

const sameState = (given: string, expected: string) =>
  given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));

export const createHinaAuthController = (hina: HinaSignInConfig) => {
  const verifier = createHinaVerifier({ hinaUrl: hina.url });

  // Remembers the sign-in in the session and hands back where to send the browser.
  const begin = (req: Request, next: NextFunction, linkAccountId: string | undefined, send: (url: string) => void) => {
    const pkce = createPkce();
    const state = randomState();
    req.session.hina = { state, verifier: pkce.verifier, startedAt: Date.now(), linkAccountId };
    req.session.save((err) => {
      if (err) return next(err);
      send(authorizeUrl({ hinaUrl: hina.url, clientId: hina.clientId, redirectUri: hina.redirectUri, challenge: pkce.challenge, state }));
    });
  };

  const start = (req: Request, res: Response, next: NextFunction) => begin(req, next, undefined, (url) => res.redirect(url));

  // Linking starts with a same-origin POST, so no other site can start it for a signed-in person.
  const startLink = (req: AuthRequest, res: Response, next: NextFunction) => begin(req, next, req.user!.id, (url) => void res.json({ url }));

  const linkStatus = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      res.json(await hinaLinkStatus(req.user!.id));
    } catch (err) {
      next(err);
    }
  };

  const unlink = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!(await unlinkHina(req.user!.id))) {
        return void res.status(409).json({ message: "Hina is the only way to sign in to this account." });
      }
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };

  // The person chose to have a new account for a Hina user that Shiori did not know.
  const create = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const waiting = req.session.hinaNew;
      delete req.session.hinaNew;
      if (!waiting || Date.now() - waiting.startedAt > PENDING_TTL_MS) {
        return void res.status(400).json({ message: "That Hina sign in has expired. Start again with Continue with Hina." });
      }
      const account = await loginWithHina(waiting.userId);
      await startSession(req, account.id);
      const view = (await getAccountView(account.id))!;
      res.json({ user: { id: view.id, email: view.email, displayName: view.displayName, plan: view.plan } });
    } catch (err) {
      next(err);
    }
  };

  // A token that fails only because Hina's keys cannot be fetched is an outage, not a bad token.
  const refusalName = async () => {
    const ok = await fetch(`${hina.url}/hina/.well-known/jwks.json`, { signal: AbortSignal.timeout(5000) }).then(
      (r) => r.ok,
      () => false,
    );
    return ok ? "HinaTokenRefused" : "HinaKeysUnavailable";
  };

  const revoke = (refreshToken: string) => void revokeTokens({ hinaUrl: hina.url, refreshToken }).catch(() => {});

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
        (late) => revoke(late.refreshToken),
      );
      // Not awaited: a slow or failing revoke must not hold up or break the sign-in.
      revoke(tokens.refreshToken);
      const who = await verifier.verify(tokens.accessToken);
      if (!who) throw Object.assign(new Error("token refused"), { name: await refusalName() });

      if (linking) {
        await loginWithHina(who.userId, { accountId: linkAccountId! });
        return settings("linked");
      }
      const account = await findHinaAccount(who.userId);
      if (!account) {
        // Not created here: someone who already has an account would be stranded in an empty one.
        req.session.hinaNew = { userId: who.userId, startedAt: Date.now() };
        return res.redirect(`${config.frontendUrl}/auth/login?hina=new`);
      }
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

  // Too many attempts: this is a page the browser is on, so answer with one.
  const limitedUrl = (req: Request) =>
    req.session?.hina?.linkAccountId ? `${config.frontendUrl}/settings?hina=failed` : `${config.frontendUrl}/auth/login?error=hina_limited`;

  return { start, startLink, linkStatus, unlink, create, callback, limitedUrl };
};
