import http from "http";
import { createApp } from "./app";
import { config } from "./config";
import { validateConfig } from "./config/validate";
import { connectPostgres } from "./config/postgres";
import { connectRedis, subClient } from "./config/redis";
import { initSocket, accountRoom } from "./config/socket";
import { startScheduler } from "./standalone/scheduler";
import { removeQueuedJobsFor } from "./queue/emailQueue";
import { startWorker } from "./standalone/bullQueue";
import { setOnConnectionRemoved } from "./services/connectionService";
import { bindStandaloneDb } from "./standalone/bindStandaloneDb";

// Before anything can use a repository.
bindStandaloneDb();

const PORT = config.port;

const { app, sessionMiddleware } = createApp();
const server = http.createServer(app);

// A deleted connection must not leave queued jobs behind. A job that is already running finishes by
// itself: it finds the connection gone and ends without writing anything.
setOnConnectionRemoved(async (connectionId) => {
  await removeQueuedJobsFor(connectionId);
});

// Redis messages carry `accountId`; only that account's sockets (room acct:<id>) receive them.
const relay = (event: "job-progress" | "job-complete") => (message: string) => {
  try {
    const data = JSON.parse(message);
    if (typeof data?.accountId !== "string") return;
    io.to(accountRoom(data.accountId)).emit(event, data);
  } catch (err) {
    console.error("❌ Socket emit error:", err);
  }
};

let io: ReturnType<typeof initSocket>;

const startServer = async () => {
  validateConfig();
  await connectPostgres();
  await connectRedis();
  io = initSocket(server, sessionMiddleware);
  await subClient.subscribe("job-progress", relay("job-progress"));
  await subClient.subscribe("job-complete", relay("job-complete"));

  // Queue worker (opens its own Redis connection)
  startWorker();

  server.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);

    // 🔥 Start scheduler AFTER server ready
    startScheduler();
    console.log("🟢 Scheduler started...");
  });
};

startServer();
