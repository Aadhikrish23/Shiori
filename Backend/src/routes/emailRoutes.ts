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
  archiveNoise
} from "../controllers/emailController";

const router = Router();

router.get("/stats", getEmailStatsController);
router.get("/dashboard", getDashboardController);
router.get("/list", getEmailListController);
router.get("/overview", getEmailOverviewController);
router.get("/:id", getSingleEmailController);
router.post("/:id/mark-important", markImportantController);
router.post("/:id/archive", archiveController);

router.post("/:id/unarchive", unarchiveController);
router.post("/:id/unmark-important", unmarkImportantController);
router.post("/archiveall",archiveNoise);

export default router;
