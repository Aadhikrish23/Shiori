import { Router } from "express";
import { googleCallback, googleStart, reconnect } from "../controllers/standaloneConnectController";
import { loadOwnedConnection } from "../middlewares/ownedConnection";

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
