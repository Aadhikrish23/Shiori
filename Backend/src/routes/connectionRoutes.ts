import { Router } from "express";
import {
  googleCallback,
  googleStart,
  list,
  reconnect,
  remove,
} from "../controllers/connectionController";
import { loadOwnedConnection } from "../middlewares/ownedConnection";

// Mounted behind requireAuth. The fixed /google/* paths come before the /:id ones.
export const createConnectionRoutes = () => {
  const router = Router();
  router.get("/", list);
  router.get("/google/start", googleStart);
  router.get("/google/callback", googleCallback);
  router.post("/:id/reconnect", loadOwnedConnection, reconnect);
  router.delete("/:id", loadOwnedConnection, remove);
  return router;
};
