import { Router } from "express";
import { list, remove } from "../controllers/connectionController";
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
