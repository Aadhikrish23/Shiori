import { Router } from "express";
import { getSchedule, saveSchedule } from "../controllers/scheduleController";
import { loadOwnedConnection } from "../middlewares/ownedConnection";

// Mounted behind requireAuth. A schedule belongs to one connection.
const router = Router();

router.get("/:connectionId", loadOwnedConnection, getSchedule as any);
router.put("/:connectionId", loadOwnedConnection, saveSchedule as any);

export default router;
