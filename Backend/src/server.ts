import http from "http";
import { createApp } from "./app";
import { config } from "./config";
import { connectPostgres } from "./config/postgres";
import { connectRedis, subClient } from "./config/redis";
import { initSocket } from "./config/socket";
import { startScheduler } from "./cron/scheduler";

// Queue system
import "./queue/worker"; // just import to start worker

const PORT = config.port;

const { app } = createApp();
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
