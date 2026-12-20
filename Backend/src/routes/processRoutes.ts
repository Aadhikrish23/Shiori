import { Router } from "express";
import {
  processBulkEmails,
  processCustomRange,
  processUserEmails,
} from "../controllers/processController";
import { cancelJob, getJobStatus } from "../controllers/jobController";

// Mounted at /api/email behind requireAuth, before the message routes (whose /:id would swallow these paths).
export const createProcessRoutes = () => {
  const router = Router();
  router.post("/process-user", processUserEmails);
  router.post("/process-custom", processCustomRange);
  router.post("/process-bulk", processBulkEmails);
  router.get("/job-status", getJobStatus);
  router.post("/cancel-job", cancelJob);
  return router;
};
