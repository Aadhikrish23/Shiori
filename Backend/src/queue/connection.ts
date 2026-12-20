import IORedis from "ioredis";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";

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
    connection.on("connect", () => log().info("bullmq redis connected"));
    connection.on("error", (err) => log().error("bullmq redis error", errorFields(err)));
  }
  return connection;
};
