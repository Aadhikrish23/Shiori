import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { io as connect, type Socket } from "socket.io-client";
import { prisma } from "../db/prisma";
import { createApp } from "../app";
import { accountRoom, initSocket } from "../config/socket";
import { setMailTransport } from "../services/mailer";
import { captureMail, cleanupAccounts, listen, newRun, signIn } from "./helpers/fakes";

// Real HTTP server, real session middleware and socket.io; sessions come from the real login route.
const run = newRun("s");
const accounts: string[] = [];
const servers: Server[] = [];
const sockets: Socket[] = [];
let n = 0;

captureMail();
const { app, sessionMiddleware } = createApp({ legacyRoutes: false, rateLimit: false });
const http = createServer(app);
servers.push(http);
const io = initSocket(http, sessionMiddleware);
let base = "";
const ready = listen(http).then((b) => (base = b));

after(async () => {
  for (const s of sockets) s.close();
  await io.close();
  setMailTransport(null);
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

const user = async () => {
  await ready;
  const s = await signIn(() => base, `${run}-${n++}@test.local`);
  accounts.push(s.accountId);
  return s;
};

const open = (cookie?: string) => {
  const s = connect(base, {
    transports: ["websocket"],
    reconnection: false,
    ...(cookie ? { extraHeaders: { cookie } } : {}),
  });
  sockets.push(s);
  return s;
};

const connected = (s: Socket) =>
  new Promise<void>((resolve, reject) => {
    s.once("connect", () => resolve());
    s.once("connect_error", reject);
  });

const events = (s: Socket, name: string) => {
  const got: unknown[] = [];
  s.on(name, (p) => got.push(p));
  return got;
};

const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));

test("a socket without a session is disconnected by the server and joins no room", async () => {
  await ready;
  const s = open();
  const reasons: string[] = [];
  s.on("disconnect", (reason) => reasons.push(reason));
  await connected(s);
  const received = events(s, "job-progress");
  await settle();

  assert.deepEqual(reasons, ["io server disconnect"]);
  assert.equal(s.connected, false);
  for (const [, serverSocket] of io.sockets.sockets) {
    assert.notEqual(serverSocket.id, s.id);
  }
  io.emit("job-progress", { leaked: true });
  await settle(100);
  assert.deepEqual(received, []);
});

test("a socket with a garbage or logged-out session cookie is disconnected too", async () => {
  await ready;
  const garbage = open("connect.sid=s%3Anot-a-real-session.signature");
  const reasons: string[] = [];
  garbage.on("disconnect", (r) => reasons.push(r));
  await connected(garbage);
  await settle();
  assert.deepEqual(reasons, ["io server disconnect"]);

  // a session that has no accountId (a connect flow in progress, say) is no good either
  const { c, cookie } = await user();
  assert.equal((await c.post("/api/auth/logout")).status, 204);
  const old = open(cookie);
  const oldReasons: string[] = [];
  old.on("disconnect", (r) => oldReasons.push(r));
  await connected(old);
  await settle();
  assert.deepEqual(oldReasons, ["io server disconnect"]);
});

test("an authenticated socket is in its own account room only", async () => {
  const a = await user();
  const sock = open(a.cookie);
  await connected(sock);
  await settle(100);

  const serverSide = io.sockets.sockets.get(sock.id!)!;
  assert.deepEqual([...serverSide.rooms].sort(), [sock.id, accountRoom(a.accountId)].sort());
});

test("events reach the owning account's sockets and nobody else's; a client `join` changes nothing", async () => {
  const a = await user();
  const b = await user();
  const sa = open(a.cookie);
  const sb = open(b.cookie);
  await Promise.all([connected(sa), connected(sb)]);
  await settle(100);
  const gotA = events(sa, "job-progress");
  const gotB = events(sb, "job-progress");

  // B tries every way a client could ask for A's room
  sb.emit("join", a.accountId);
  sb.emit("join", accountRoom(a.accountId));
  sb.emit("join", [a.accountId]);
  await settle(150);

  io.to(accountRoom(a.accountId)).emit("job-progress", { connectionId: "c-a", stage: "processing" });
  io.to(accountRoom(b.accountId)).emit("job-progress", { connectionId: "c-b", stage: "fetching" });
  await settle();

  assert.deepEqual(gotA, [{ connectionId: "c-a", stage: "processing" }]);
  assert.deepEqual(gotB, [{ connectionId: "c-b", stage: "fetching" }]);

  const serverB = io.sockets.sockets.get(sb.id!)!;
  assert.ok(!serverB.rooms.has(accountRoom(a.accountId)));
  assert.ok(!serverB.rooms.has(a.accountId));
  assert.equal(serverB.rooms.size, 2); // its own id and its account room
});

test("two sockets of one account both receive its events", async () => {
  const a = await user();
  const s1 = open(a.cookie);
  const s2 = open(a.cookie);
  await Promise.all([connected(s1), connected(s2)]);
  await settle(100);
  const g1 = events(s1, "job-complete");
  const g2 = events(s2, "job-complete");
  io.to(accountRoom(a.accountId)).emit("job-complete", { connectionId: "c" });
  await settle();
  assert.equal(g1.length, 1);
  assert.equal(g2.length, 1);
});
