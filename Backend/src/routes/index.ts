import type { Express } from "express";
import { requireAuth } from "../middlewares/auth.middleware";
import tagRoutes from "./tag.routes";

// Routers that do not take a connection and are not needed by the connection tests.
export const mountLegacyRoutes = (app: Express) => {
  app.use("/api/tags", requireAuth, tagRoutes);
};
