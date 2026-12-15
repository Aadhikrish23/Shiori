import express, { Request, Response } from "express";
import dotenv from "dotenv";
import session from "express-session";
import { requireAuth } from "./middlewares/auth.middleware";
import cors from "cors";
dotenv.config();

import emailRoutes from "./routes/emailRoutes";
import { errorHandler } from "./middlewares/errorHandler";
import { connectPostgres } from "./config/postgres";
import { connectRedis } from "./config/redis";
import authRoutes from "./routes/authRoutes";
import { startScheduler } from "./cron/scheduler";

// Queue system
import "./queue/worker"; // just import to start worker
import tagRoutes from "./routes/tag.routes";
import labelConfigRoutes from "./routes/labelConfig.routes";
import scheduleRoutes from "./routes/schedule.routes";
import http from "http";
import { initSocket } from "./config/socket";
import { subClient } from "./config/redis";

const PORT = process.env.PORT || 3000;

const app = express();
app.use(
  cors({
    origin: "http://localhost:5173", // your frontend
    credentials: true,
  }),
);
app.use(express.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET!,
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: process.env.NODE_ENV === "production",
      httpOnly: true,
    },
  }),
);

app.use("/api/email", requireAuth, emailRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/tags", requireAuth, tagRoutes);

app.use("/api/labels", requireAuth, labelConfigRoutes);
app.use("/api/schedule", requireAuth, scheduleRoutes);

app.get("/", (req: Request, res: Response) => {
  res.send("Server is working...🥳🥳");
});

app.use(errorHandler);
const server = http.createServer(app);
const startServer = async () => {
  await connectPostgres();
  await connectRedis();
  const io = initSocket(server);
  await subClient.subscribe("job-progress", (message) => {
  try {
    const data = JSON.parse(message);
    io.to(data.userId).emit("job-progress", data);
  } catch (err) {
    console.error("❌ Socket emit error:", err);
  }
});

  await subClient.subscribe("job-complete", (message) => {
    const data = JSON.parse(message);
    io.to(data.userId).emit("job-complete", data);
  });

  server.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);

    // 🔥 Start scheduler AFTER server ready
    startScheduler();
    console.log("🟢 Scheduler started...");
  });
};

startServer();
