import { RequestHandler, Router } from "express";
import {
  getDashboardController,
  getEmailStatsController,
  getEmailListController,
  getEmailOverviewController,
  getSingleEmailController,
  suggestReplyController,
  saveReplyDraftController,
  markImportantController,
  archiveController,
  unarchiveController,
  unmarkImportantController,
  archiveNoise,
} from "../controllers/emailController";
import { loadOwnedConnection } from "../middlewares/ownedConnection";

// Mounted at /api/email behind requireAuth, after the process routes. The fixed one-segment paths
// come first; the message routes are two segments (/:connectionId/:id), so they can never capture them.
//
// `suggestLimiter` and `draftLimiter` (per account, see app.ts) run before anything else on the two reply
// routes; without them (tests) there is no limit. There is no route that sends mail.
const noLimit: RequestHandler = (_req, _res, next) => next();

export const createMessageRoutes = (
  limiters: { suggestLimiter?: RequestHandler; draftLimiter?: RequestHandler } = {},
) => {
  const router = Router();
  const { suggestLimiter = noLimit, draftLimiter = noLimit } = limiters;

  router.get("/stats", getEmailStatsController);
  router.get("/dashboard", getDashboardController);
  router.get("/list", getEmailListController);
  router.get("/overview", getEmailOverviewController);
  router.post("/archiveall", archiveNoise);

  router.get("/:connectionId/:id", loadOwnedConnection, getSingleEmailController);
  router.post("/:connectionId/:id/mark-important", loadOwnedConnection, markImportantController);
  router.post("/:connectionId/:id/unmark-important", loadOwnedConnection, unmarkImportantController);
  router.post("/:connectionId/:id/suggest-reply", suggestLimiter, loadOwnedConnection, suggestReplyController);
  router.post("/:connectionId/:id/reply-draft", draftLimiter, loadOwnedConnection, saveReplyDraftController);
  router.post("/:connectionId/:id/archive", loadOwnedConnection, archiveController);
  router.post("/:connectionId/:id/unarchive", loadOwnedConnection, unarchiveController);

  return router;
};
