import type { Server as HttpServer } from "http";
import type { RequestHandler } from "express";
import { Server } from "socket.io";
import { config } from "./index";
import { isUuid } from "../types/ids";
import { isAllowedOrigin } from "../middlewares/originCheck";

let io: Server;

// The one room an account's sockets share. Job events are emitted here.
export const accountRoom = (accountId: string) => `acct:${accountId}`;

// `sessionMiddleware` is the same express-session middleware the HTTP app uses, so a socket is
// recognised by the session cookie of its handshake. The room is decided here, from the session,
// and never from anything the client sends.
export const initSocket = (server: HttpServer, sessionMiddleware: RequestHandler) => {
  io = new Server(server, {
    // A browser always sends Origin; one from another site is refused before any session is read.
    allowRequest: (req, callback) => callback(null, isAllowedOrigin(req.headers.origin)),
    cors: {
      origin: config.frontendUrl,
      credentials: true,
    },
  });

  io.engine.use(sessionMiddleware);

  io.on("connection", (socket) => {
    const accountId = (socket.request as { session?: { accountId?: unknown } }).session?.accountId;

    if (!isUuid(accountId)) {
      socket.disconnect(true);
      return;
    }

    socket.join(accountRoom(accountId));
  });

  return io;
};

export const getIO = () => {
  if (!io) throw new Error("Socket not initialized");
  return io;
};
