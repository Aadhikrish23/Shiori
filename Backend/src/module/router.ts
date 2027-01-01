import { Router, type RequestHandler } from "express";
import { createConnectionRoutes } from "../routes/connectionRoutes";
import { createProcessRoutes } from "../routes/processRoutes";
import { createMessageRoutes } from "../routes/emailRoutes";
import labelConfigRoutes from "../routes/labelConfig.routes";
import scheduleRoutes from "../routes/schedule.routes";
import { meHandler } from "./auth";
import { createGoogleSetupRoutes } from "../controllers/googleSetupController";
import type { GoogleAppStore } from "./googleApp";

export interface RouterOptions {
  // Puts the caller's account on `req.user` (Hina: createAuthenticated(ctx.auth.getAuth); standalone: the session guards
  // that app.ts mounts in front, so a pass-through here). A request it refuses never reaches a Shiori route.
  authenticated: RequestHandler;
  // Inside Hina: the screen that uploads the Google app.
  googleApp?: GoogleAppStore;
  // Mount the tag router.
  tags?: boolean;
  // Per-account limits of the two reply routes. Without them there is no limit.
  replyLimiters?: { suggestLimiter?: RequestHandler; draftLimiter?: RequestHandler };
}

// Everything Shiori answers that does not depend on how the caller signed in. Paths are relative to wherever the router
// is mounted: at the root standalone, at /m/shiori in Hina (so the identity check is GET /m/shiori/api/me; the
// standalone session check stays GET /api/auth/me).
//
// This router holds Shiori's own routes only. It installs no body parser, CORS, helmet, rate limiter, 404 or error
// handler: the host (Hina) or createApp (standalone) provides them. No /api/auth route and no session route lives here.
export function createShioriRouter(o: RouterOptions): Router {
  const router = Router();
  const { authenticated } = o;

  router.get("/api/me", authenticated, meHandler);
  router.use("/api/connections", authenticated, createConnectionRoutes());

  // Process routes first: the message routes' /:connectionId/:id would otherwise swallow their paths.
  const email = Router();
  email.use(createProcessRoutes());
  email.use(createMessageRoutes(o.replyLimiters));
  router.use("/api/email", authenticated, email);

  router.use("/api/labels", authenticated, labelConfigRoutes);
  router.use("/api/schedule", authenticated, scheduleRoutes);
  if (o.googleApp) router.use("/api/setup/google", authenticated, createGoogleSetupRoutes(o.googleApp));

  if (o.tags) {
    // Loaded on demand so tests that never use tags do not pull in its controller.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    router.use("/api/tags", authenticated, require("../routes/tag.routes").default);
  }
  return router;
}
