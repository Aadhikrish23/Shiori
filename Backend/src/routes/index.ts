import type { Express } from "express";
import { requireAuth } from "../middlewares/auth.middleware";
import emailRoutes from "./emailRoutes";
import tagRoutes from "./tag.routes";
import labelConfigRoutes from "./labelConfig.routes";
import scheduleRoutes from "./schedule.routes";

// The mailbox-facing routers. They pull in the Gmail/queue code, which later tasks move to
// connections; keeping them behind this function lets `createApp({ legacyRoutes: false })`
// run without loading any of it.
export const mountLegacyRoutes = (app: Express) => {
  app.use("/api/email", requireAuth, emailRoutes);
  app.use("/api/tags", requireAuth, tagRoutes);
  app.use("/api/labels", requireAuth, labelConfigRoutes);
  app.use("/api/schedule", requireAuth, scheduleRoutes);
};
