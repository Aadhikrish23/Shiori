import { Router } from "express";
import {
  getDashboardController,
  getEmailStatsController,
  getEmailListController,
  getEmailOverviewController,
  getSingleEmailController,
  markImportantController,
  archiveController,
  unarchiveController,
  unmarkImportantController,
  archiveNoise,
} from "../controllers/emailController";
import { loadOwnedConnection } from "../middlewares/ownedConnection";

// Mounted at /api/email behind requireAuth, after the process routes. The fixed one-segment paths
// come first; the message routes are two segments (/:connectionId/:id), so they can never capture them.
export const createMessageRoutes = () => {
  const router = Router();

  router.get("/stats", getEmailStatsController);
  router.get("/dashboard", getDashboardController);
  router.get("/list", getEmailListController);
  router.get("/overview", getEmailOverviewController);
  router.post("/archiveall", archiveNoise);

  router.get("/:connectionId/:id", loadOwnedConnection, getSingleEmailController);
  router.post("/:connectionId/:id/mark-important", loadOwnedConnection, markImportantController);
  router.post("/:connectionId/:id/unmark-important", loadOwnedConnection, unmarkImportantController);
  router.post("/:connectionId/:id/archive", loadOwnedConnection, archiveController);
  router.post("/:connectionId/:id/unarchive", loadOwnedConnection, unarchiveController);

  return router;
};
