import crypto from "crypto";
import express, { Request, Response, Router } from "express";
import session from "express-session";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { config } from "./config";
import { errorHandler } from "./middlewares/errorHandler";
import { createAuthRoutes } from "./routes/authRoutes";
import { createConnectionRoutes } from "./routes/connectionRoutes";
import { createProcessRoutes } from "./routes/processRoutes";
import { createMessageRoutes } from "./routes/emailRoutes";
import labelConfigRoutes from "./routes/labelConfig.routes";
import scheduleRoutes from "./routes/schedule.routes";
import { makeRequireAuth, requireAuth } from "./middlewares/auth.middleware";
import { requireSameOrigin } from "./middlewares/originCheck";

export type CreateAppOptions = {
  // Mount the tag router.
  legacyRoutes?: boolean;
  // Per-IP limit on /auth/login and /auth/register. `false` disables it.
  rateLimit?: boolean | { limit: number; windowMs: number };
  sessionSecret?: string;
  // Reverse proxies in front of the app (hops). Defaults to TRUST_PROXY; unset means none.
  trustProxy?: number;
};

const resolveSessionSecret = (given?: string) => {
  const secret = given ?? config.sessionSecret;
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") throw new Error("SESSION_SECRET is required in production");
  console.warn("SESSION_SECRET is not set: using a random one, sessions will not survive a restart.");
  return crypto.randomBytes(32).toString("hex");
};

// Builds the HTTP app without touching Redis, the queue, the scheduler or sockets, so tests can
// mount it. `startServer` (server.ts) adds those. The session middleware is returned so socket.io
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
      windowMs: typeof rateLimitOption === "object" ? rateLimitOption.windowMs : 15 * 60 * 1000,
      limit: typeof rateLimitOption === "object" ? rateLimitOption.limit : 10,
      standardHeaders: "draft-7",
      legacyHeaders: false,
      message: { message: "Too many attempts. Try again in a few minutes." },
    });
  const limiters = rateLimitOption ? { login: makeLimiter(true), register: makeLimiter(false) } : undefined;

  app.use("/api/auth", createAuthRoutes({ limiters }));
  // A browser that opens the Google connect link without a session goes to the sign-in page, not to a JSON 401.
  const connectGuard = makeRequireAuth(undefined, { htmlRedirect: () => `${config.frontendUrl}/auth/login` });
  app.use(
    "/api/connections",
    (req, res, next) => (req.path === "/google/start" ? connectGuard(req, res, next) : requireAuth(req, res, next)),
    createConnectionRoutes(),
  );
  // Job, schedule and message routes sit under one guard. Job and schedule routes only reach the queue
  // through `getEmailQueue`, which opens Redis on first use, so mounting them is safe in tests. The
  // message routes come after the process routes: both live under /api/email.
  const emailRouter = Router();
  emailRouter.use(createProcessRoutes());
  emailRouter.use(createMessageRoutes());
  app.use("/api/email", requireAuth, emailRouter);
  app.use("/api/labels", requireAuth, labelConfigRoutes);
  app.use("/api/schedule", requireAuth, scheduleRoutes);

  if (legacyRoutes) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./routes").mountLegacyRoutes(app);
  }

  app.get("/", (_req: Request, res: Response) => {
    res.send("Server is working...🥳🥳");
  });

  app.use(errorHandler);
  return { app, sessionMiddleware };
};
