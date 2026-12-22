import crypto from "crypto";
import express, { Request, RequestHandler, Response, Router } from "express";
import session from "express-session";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { config } from "./config";
import { errorHandler } from "./middlewares/errorHandler";
import { createAuthRoutes } from "./routes/authRoutes";
import { createStandaloneConnectRoutes } from "./routes/standaloneConnectRoutes";
import { createShioriRouter } from "./module/router";
import { makeRequireAuth, requireAuth } from "./middlewares/auth.middleware";
import { requireSameOrigin } from "./middlewares/originCheck";
import type { AuthRequest } from "./types/express";
import type { HinaSignInConfig } from "./standalone/env";

export type CreateAppOptions = {
  // Mount the tag router.
  legacyRoutes?: boolean;
  // Replaces the default Shiori router (createShioriRouter with the pass-through guard, the tag router and the reply
  // limiters of this app). The standalone guards and /api/auth routes stay in front of it: the session guards on
  // /api/connections, /api/me, /api/email, /api/labels, /api/schedule and /api/tags still apply to an injected router.
  router?: Router;
  // "Sign in with Hina". Omitted: its routes are not mounted.
  hina?: HinaSignInConfig;
  // Per-IP limit on /auth/login, /auth/register and the Hina callback. `false` disables it.
  rateLimit?: boolean | { limit: number; windowMs: number };
  sessionSecret?: string;
  // Reverse proxies in front of the app (hops). Defaults to TRUST_PROXY; unset means none.
  trustProxy?: number;
  // Per-account limits of the two reply routes (default: 20 suggestions and 60 draft saves per 10 minutes, on unless
  // `rateLimit` is false). An object overrides the numbers even when `rateLimit` is false; `false` turns that one off.
  suggestRateLimit?: false | { limit: number; windowMs: number };
  draftRateLimit?: false | { limit: number; windowMs: number };
};

const resolveSessionSecret = (given?: string) => {
  const secret = given ?? config.sessionSecret;
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") throw new Error("SESSION_SECRET is required in production");
  console.warn("SESSION_SECRET is not set: using a random one, sessions will not survive a restart.");
  return crypto.randomBytes(32).toString("hex");
};

// Builds the HTTP app without touching Redis, the queue, the scheduler or sockets, so tests can
// mount it. `startStandalone` (standalone.ts, called by server.ts) adds those. The session middleware is returned so socket.io
// can read the same session.
export const createApp = (options: CreateAppOptions = {}) => {
  const { legacyRoutes = true, rateLimit: rateLimitOption = true } = options;

  const app = express();
  const trustProxy = options.trustProxy ?? config.trustProxy;
  // Behind a TLS-terminating proxy the secure session cookie needs X-Forwarded-Proto to be believed.
  if (trustProxy) app.set("trust proxy", trustProxy);
  app.use(
    cors({
      origin: config.frontendUrl,
      credentials: true,
    }),
  );
  app.use(express.json());
  app.use(requireSameOrigin);

  const sessionMiddleware = session({
    secret: resolveSessionSecret(options.sessionSecret),
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: process.env.NODE_ENV === "production",
      httpOnly: true,
      sameSite: "lax",
    },
  });
  app.use(sessionMiddleware);

  const makeLimiter = (skipSuccessfulRequests: boolean) =>
    rateLimit({
      skipSuccessfulRequests,
      // A browser flow fails with a redirect, so the status alone does not say whether it succeeded.
      requestWasSuccessful: (_req, res) => res.statusCode < 400 && !res.locals.authFailed,
      windowMs: typeof rateLimitOption === "object" ? rateLimitOption.windowMs : 15 * 60 * 1000,
      limit: typeof rateLimitOption === "object" ? rateLimitOption.limit : 10,
      standardHeaders: "draft-7",
      legacyHeaders: false,
      message: { message: "Too many attempts. Try again in a few minutes." },
      // A browser navigation (the Hina callback) names a page to go to instead of a JSON body.
      handler: (_req, res, _next, options) => {
        if (res.locals.limitedRedirect) return void res.redirect(res.locals.limitedRedirect);
        res.status(options.statusCode).send(options.message);
      },
    });
  const limiters = rateLimitOption ? { login: makeLimiter(true), register: makeLimiter(false) } : undefined;

  // Reply routes of the default router: counted per signed-in account (never per address), so one account cannot use up another's turns.
  const replyLimiter = (given: CreateAppOptions["suggestRateLimit"], dflt: { limit: number; windowMs: number }) => {
    const chosen = given === undefined ? (rateLimitOption === false ? false : dflt) : given;
    if (!chosen) return undefined;
    return rateLimit({
      windowMs: chosen.windowMs,
      limit: chosen.limit,
      standardHeaders: "draft-7",
      legacyHeaders: false,
      keyGenerator: (req) => (req as AuthRequest).user?.id ?? "anonymous",
      message: { message: "Too many reply requests. Try again in a few minutes.", code: "rate_limited" },
    });
  };
  const replyLimiters = {
    suggestLimiter: replyLimiter(options.suggestRateLimit, { limit: 20, windowMs: 10 * 60 * 1000 }),
    draftLimiter: replyLimiter(options.draftRateLimit, { limit: 60, windowMs: 10 * 60 * 1000 }),
  };

  app.use("/api/auth", createAuthRoutes({ limiters, hina: options.hina }));

  // Standalone identity is the browser session: each prefix sits behind requireAuth here, so the shared router needs no
  // guard of its own (a pass-through) and the 401 bodies stay exactly as they were.
  // A browser that opens the Google connect link without a session goes to the sign-in page, not to a JSON 401.
  const connectGuard = makeRequireAuth(undefined, { htmlRedirect: () => `${config.frontendUrl}/auth/login` });
  app.use("/api/connections", (req, res, next) =>
    req.path === "/google/start" ? connectGuard(req, res, next) : requireAuth(req, res, next),
  );
  for (const prefix of ["/api/me", "/api/email", "/api/labels", "/api/schedule", ...(legacyRoutes ? ["/api/tags"] : [])]) {
    app.use(prefix, requireAuth);
  }
  // The session-based Google connect routes exist only here, before the shared /api/connections/:id routes.
  app.use("/api/connections", createStandaloneConnectRoutes());

  // Job, schedule and message routes only reach the queue through `getEmailQueue`, which throws QueueNotBound until a queue is
  // installed (standalone's startup or the host), so mounting them is safe in tests.
  const passThrough: RequestHandler = (_req, _res, next) => next();
  app.use(options.router ?? createShioriRouter({ authenticated: passThrough, tags: legacyRoutes, replyLimiters }));

  app.get("/", (_req: Request, res: Response) => {
    res.send("Server is working...🥳🥳");
  });

  app.use(errorHandler);
  return { app, sessionMiddleware };
};
