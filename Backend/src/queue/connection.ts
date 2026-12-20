import IORedis from "ioredis";

// Created on first use, never at import time, so tests (and anything that only imports the queue
// types) never open a Redis socket.
let connection: IORedis | undefined;

export const getRedisConnection = (): IORedis => {
  if (!connection) {
    connection = new IORedis({
      host: "127.0.0.1",
      port: 6379,
      maxRetriesPerRequest: null, // REQUIRED for BullMQ
    });
    connection.on("connect", () => console.log("🟢 BullMQ Redis connected"));
    connection.on("error", (err) => console.error("🔴 BullMQ Redis error:", err.message));
  }
  return connection;
};
