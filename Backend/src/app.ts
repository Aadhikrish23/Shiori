import crypto from "crypto";
import express, { Request, Response } from "express";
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
import { requireAuth } from "./middlewares/auth.middleware";

export type CreateAppOptions = {
  // Mount the tag router.
  legacyRoutes?: boolean;
  // Per-IP limit on /auth/login and /auth/register. `false` disables it.
  rateLimit?: boolean | { limit: number; windowMs: number };
  sessionSecret?: string;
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
  app.use(
    cors({
      origin: config.frontendUrl,
      credentials: true,
    }),
  );
  app.use(express.json());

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
  app.use("/api/connections", requireAuth, createConnectionRoutes());
  // Job and schedule routes are per connection. They only reach the queue through `getEmailQueue`,
  // which opens Redis on first use, so mounting them is safe in tests.
  app.use("/api/email", requireAuth, createProcessRoutes());
  // Message routes come after the process routes: both live under /api/email.
  app.use("/api/email", requireAuth, createMessageRoutes());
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
