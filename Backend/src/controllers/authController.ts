import { errorFields } from "../utils/logFields";
import { consoleLogger } from "../standalone/logger";
import crypto from "crypto";
import { Request, Response, NextFunction } from "express";
import { config } from "../config";
import {
  AuthError,
  getAccountView,
  getGoogleLoginUrl,
  loginWithGoogle,
  loginWithPassword,
  registerWithPassword,
  verifyEmail,
} from "../services/authService";
import type { AuthRequest, AuthUser } from "../types/express";

const loginPage = (query: string) => `${config.frontendUrl}/auth/login?${query}`;

// A fresh session id on every login, so an id planted before login is worthless.
export const startSession = (req: Request, accountId: string) =>
  new Promise<void>((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.accountId = accountId;
      req.session.save((err2) => (err2 ? reject(err2) : resolve()));
    });
  });

const publicUser = (u: AuthUser) => ({
  id: u.id,
  email: u.email,
  displayName: u.displayName,
  plan: u.plan,
});

export const register = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email, password, displayName } = req.body ?? {};
    await registerWithPassword({ email, password, displayName });
    res.status(201).json({
      message: "Check your inbox for a link to confirm your email address.",
    });
  } catch (err) {
    if (err instanceof AuthError && (err.code === "weak" || err.code === "bad_input")) {
      return res.status(400).json({ message: err.message });
    }
    next(err);
  }
};

export const verify = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = typeof req.query.token === "string" ? req.query.token : "";
    const ok = token ? await verifyEmail(token) : false;
    res.redirect(loginPage(`verified=${ok ? 1 : 0}`));
  } catch (err) {
    next(err);
  }
};

export const login = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email, password } = req.body ?? {};
    const { account } = await loginWithPassword(email, password);
    await startSession(req, account.id);
    const view = (await getAccountView(account.id))!;
    res.json({ user: publicUser(view) });
  } catch (err) {
    if (err instanceof AuthError) {
      if (err.code === "unverified") {
        return res.status(403).json({ message: err.message, code: "unverified" });
      }
      if (err.code === "invalid") {
        return res.status(401).json({ message: "Incorrect email or password." });
      }
    }
    next(err);
  }
};

export const logout = (req: Request, res: Response) => {
  const done = () => {
    res.clearCookie("connect.sid", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
    res.status(204).end();
  };
  if (!req.session) return done();
  req.session.destroy(() => done());
};

export const me = (req: AuthRequest, res: Response) => {
  // requireAuth (with the `{ user: null }` body) has already loaded the account.
  res.json({ user: publicUser(req.user!) });
};

export const googleLogin = (req: Request, res: Response, next: NextFunction) => {
  try {
    const state = crypto.randomBytes(24).toString("hex");
    req.session.googleState = state;
    req.session.save((err) => {
      if (err) return next(err);
      res.redirect(getGoogleLoginUrl(state));
    });
  } catch (err) {
    next(err);
  }
};

export const googleCallback = async (req: Request, res: Response) => {
  const fail = () => res.redirect(loginPage("error=google"));
  try {
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const state = typeof req.query.state === "string" ? req.query.state : "";
    // One-time on every path: a state that has been presented is gone, valid or not.
    const expected = req.session?.googleState;
    if (req.session) delete req.session.googleState;
    if (!code || !expected || state.length !== expected.length ||
        !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(expected))) {
      return fail();
    }
    const account = await loginWithGoogle(code);
    await startSession(req, account.id);
    res.redirect(`${config.frontendUrl}/dashboard`);
  } catch (err) {
    if (!(err instanceof AuthError)) consoleLogger.error("Google login failed", errorFields(err));
    fail();
  }
};
