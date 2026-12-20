import type { Server as HttpServer } from "http";
import type { RequestHandler } from "express";
import { createClient } from "redis";
import { accountRoom, initSocket } from "../config/socket";
import type { Publish } from "../queue/publish";
import { errorFields } from "../utils/logFields";
import { consoleLogger } from "./logger";

// The Redis side of live job progress: the worker publishes "job-progress" / "job-complete" on Redis, and every account's
// sockets (room acct:<id>) receive the ones that carry their accountId.

export interface RedisBus {
  connect(): Promise<void>;
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(channel: string, listener: (message: string) => void): Promise<unknown>;
  close(): Promise<void>;
}

// Two connections (a subscribed connection cannot publish), the same as before.
export function createRedisBus(url: string): RedisBus {
  const pub = createClient({ url });
  const sub = createClient({ url });
  const onError = (label: string) => (err: unknown) => consoleLogger.error(`Redis ${label} error`, errorFields(err));
  pub.on("error", onError("pub"));
  sub.on("error", onError("sub"));
  return {
    async connect() {
      if (!pub.isOpen) await pub.connect();
      if (!sub.isOpen) await sub.connect();
      console.log("🟢 Redis connected (all clients)");
    },
    publish: (channel, message) => pub.publish(channel, message),
    subscribe: (channel, listener) => sub.subscribe(channel, listener),
    async close() {
      await Promise.allSettled([pub.isOpen ? pub.quit() : undefined, sub.isOpen ? sub.quit() : undefined]);
    },
  };
}

// What setPublisher installs: events go to Redis as JSON.
export const redisPublisher =
  (bus: Pick<RedisBus, "publish">): Publish =>
  async (channel, payload) => {
    await bus.publish(channel, JSON.stringify(payload));
  };

// Redis messages carry `accountId`; only that account's room receives them.
const relay = (io: ReturnType<typeof initSocket>, event: "job-progress" | "job-complete") => (message: string) => {
  try {
    const data = JSON.parse(message);
    if (typeof data?.accountId !== "string") return;
    io.to(accountRoom(data.accountId)).emit(event, data);
  } catch (err) {
    consoleLogger.error("Socket emit error", errorFields(err));
  }
};

export async function startSocketRelay(server: HttpServer, sessionMiddleware: RequestHandler, bus: Pick<RedisBus, "subscribe">) {
  const io = initSocket(server, sessionMiddleware);
  await bus.subscribe("job-progress", relay(io, "job-progress"));
  await bus.subscribe("job-complete", relay(io, "job-complete"));
  return io;
}
