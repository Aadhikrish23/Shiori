import { Router } from "express";
import {
  googleCallback,
  googleStart,
  list,
  reconnect,
  remove,
} from "../controllers/connectionController";
import { complete, link } from "../controllers/connectLinkController";
import { loadOwnedConnection } from "../middlewares/ownedConnection";

// The connection routes both deployments share (list and disconnect). Mounted at /api/connections behind the
// caller's authentication. Whatever must come before /:id (the Google link routes) is added in module/router.ts.
export const createConnectionRoutes = () => {
  const router = Router();
  router.get("/", list);
  // The session-less Gmail connect (Hina's replacement for the browser-session flow); before /:id.
  router.post("/google/link", link);
  router.post("/google/complete", complete);
  router.delete("/:id", loadOwnedConnection, remove);
  return router;
};

// Standalone only: the browser-session Google connect flow (redirect to Google and back) and the reconnect route.
// Mounted at /api/connections behind requireAuth (the HTML-redirect guard for /google/start), before the shared
// router. Inside Hina these do not exist: the host owns identity and the link/complete routes replace them.
export const createStandaloneConnectRoutes = () => {
  const router = Router();
  router.get("/google/start", googleStart);
  router.get("/google/callback", googleCallback);
  router.post("/:id/reconnect", loadOwnedConnection, reconnect);
  return router;
};
