import "express-session";
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { prisma } from "../db/prisma";
import * as connectionRepo from "../repositories/connectionRepo";
import { bindRuntime, runtime } from "../module/runtime";
import type { Logger } from "../module/runtime";
import { consoleLogger } from "../standalone/logger";
import { processEmailsJob } from "../jobs/processEmailsJob";
import type { JobDeps } from "../jobs/processEmailsJob";
import { handleJob } from "../queue/worker";
import { completeGoogleConnect, setGoogleConnectClient } from "../services/connectionService";
import { googleCallback } from "../controllers/standaloneConnectController";
import { suggestReplyController } from "../controllers/emailController";
import * as replyService from "../services/replyService";
import { providerFor } from "../services/providers";
import { FakeProvider, cleanupAccounts, makeAccount, makeConnection, makeLabel, newRun, ReconnectRequired } from "./helpers/fakes";
import type { ProviderMessage } from "../services/providers";

// What the module logs goes to the bound logger (inside Hina: the host's tagged logger), never to console, and none
// of it may carry mail text, tokens, OAuth codes or the connect `state`.

const run = newRun("lg");
const accounts: string[] = [];
after(async () => {
  await cleanupAccounts(accounts);
  await prisma.$disconnect();
});

const SUBJECT = "SUBJECT-MARK-7f3";
const SENDER = "sender-mark-7f3@leak.test";
const SNIPPET = "SNIPPET-MARK-7f3";
const BODY = "BODY-MARK-7f3";
const TOKEN = "TOKEN-MARK-7f3";
const CODE = "AUTHCODE-MARK-7f3";
const STATE = "STATE-MARK-7f3";
const MARKERS = [SUBJECT, SENDER, SNIPPET, BODY, TOKEN, CODE, STATE];

type Entry = { level: "info" | "warn" | "error"; message: string; fields: Record<string, unknown> };

const recorder = (): { logger: Logger; entries: Entry[] } => {
  const entries: Entry[] = [];
  const make = (base: Record<string, unknown>): Logger => {
    const push = (level: Entry["level"]) => (message: string, fields?: Record<string, unknown>) =>
      void entries.push({ level, message, fields: { ...base, ...fields } });
    return {
      info: push("info"),
      warn: push("warn"),
      error: push("error"),
      child: (fields) => make({ ...base, ...fields }),
    };
  };
  return { logger: make({}), entries };
};

// Runs `fn` with a recording logger bound as the runtime's and every console method throwing.
async function recorded(fn: () => Promise<unknown>): Promise<Entry[]> {
  const original = runtime();
  const { logger, entries } = recorder();
  bindRuntime({ ...original, logger });
  const names = ["log", "info", "warn", "error", "debug"] as const;
  const saved = names.map((k) => console[k]);
  for (const k of names)
    console[k] = () => {
      throw new Error(`console.${k} was called`);
    };
  try {
    await fn();
  } finally {
    names.forEach((k, i) => (console[k] = saved[i]));
    bindRuntime(original);
  }
  return entries;
}

const marked = (id: string): ProviderMessage => ({ externalId: id, subject: SUBJECT, sender: SENDER, snippet: SNIPPET });

const jobSetup = async (label = "work") => {
  const account = await makeAccount();
  accounts.push(account.id);
  const connection = await makeConnection(account.id, `${run}-${accounts.length}@x.test`);
  await makeLabel(account.id, label, ["project"]);
  return { account, connection };
};

const aiFake: JobDeps["classify"] = async (input: any) =>
  input.emails.map((e: any) => ({ id: e.id, label: "work", type: "primary", action: "info", confidence: 0.9, important: false }));

const jobDeps = (provider: FakeProvider, classify = aiFake): Partial<JobDeps> => ({
  providerFor: async () => provider,
  classify,
  publish: async () => {},
});

const noMarkers = (entries: Entry[], what: string) => {
  const text = JSON.stringify(entries);
  for (const m of MARKERS) assert.ok(!text.includes(m), `${m} appears in the ${what} log: ${text.slice(0, 300)}`);
};

test("logging: a job run writes through the runtime logger and never through console", async () => {
  const { account, connection } = await jobSetup();
  const provider = new FakeProvider([[marked("m1"), marked("m2")]]);
  const entries = await recorded(async () => {
    const out = await processEmailsJob(
      { connectionId: connection.id, accountId: account.id, traceId: "trace-lg-1" },
      { data: {} },
      jobDeps(provider),
    );
    assert.deepEqual(out, { processedCount: 2 });
  });
  assert.ok(entries.length >= 2, "start and complete are logged");
  assert.ok(entries.some((e) => /job start/i.test(e.message) && e.fields.traceId === "trace-lg-1"));
  assert.ok(entries.some((e) => /job complete/i.test(e.message) && e.fields.processedCount === 2));
});

test("logging: no logged field contains a subject, sender, snippet, token or code", async () => {
  const { account, connection } = await jobSetup();
  const base = { connectionId: connection.id, accountId: account.id, traceId: "trace-lg-2" };

  // job: success
  const ok = await recorded(() =>
    processEmailsJob(base, { data: {} }, jobDeps(new FakeProvider([[marked("m1")]]))),
  );
  assert.ok(ok.length > 0);
  noMarkers(ok, "job success");

  // job: the AI call fails with a message that holds mail text and a token
  const aiFails = await recorded(() =>
    processEmailsJob(
      base,
      { data: {} },
      jobDeps(new FakeProvider([[marked("m2")]]), async () => {
        throw Object.assign(new Error(`ai failed on ${SUBJECT} from ${SENDER}: ${SNIPPET} ${TOKEN}`), { code: "E_AI" });
      }),
    ).catch(() => undefined),
  );
  assert.ok(aiFails.some((e) => e.level === "error"));
  noMarkers(aiFails, "job AI failure");

  // job: the mailbox stream fails
  const streamFails = await recorded(() =>
    processEmailsJob(
      base,
      { data: {} },
      jobDeps(new FakeProvider([[marked("m3")]], new Error(`stream died ${SENDER} ${TOKEN}`))),
    ).catch(() => undefined),
  );
  assert.ok(streamFails.some((e) => e.level === "error"));
  noMarkers(streamFails, "job stream failure");

  // job: the mailbox needs a new login
  const reconnect = await recorded(() =>
    processEmailsJob(base, { data: {} }, {
      ...jobDeps(new FakeProvider([])),
      providerFor: async () => {
        throw new ReconnectRequired();
      },
    }).catch(() => undefined),
  );
  assert.ok(reconnect.some((e) => e.level === "error"));
  noMarkers(reconnect, "job reconnect");

  // worker: the job throws a message with mail text, and the run lock cannot be released
  const worker = await recorded(() =>
    handleJob(
      { id: "j1", data: { connectionId: connection.id, accountId: account.id, traceId: "trace-lg-3", jobType: "free" } } as any,
      {
        process: async () => {
          throw new Error(`job failed ${SUBJECT} ${TOKEN}`);
        },
        repo: {
          recordProcessed: async () => {},
          finishRun: async () => {
            throw Object.assign(new Error(`lock ${SENDER}`), { code: "P1001" });
          },
        },
        publish: async () => {},
      } as any,
    ).catch(() => undefined),
  );
  assert.ok(worker.filter((e) => e.level === "error").length >= 2);
  noMarkers(worker, "worker failure");

  // connect: Google's exchange fails with a message holding the code, then the controller fails unexpectedly
  setGoogleConnectClient({
    exchangeCode: async () => {
      throw Object.assign(new Error(`invalid_grant for code ${CODE} state ${STATE}`), { code: 400 });
    },
    revoke: async () => {},
  });
  const connect = await recorded(async () => {
    const res = await completeGoogleConnect(account.id, CODE, STATE, { nonce: STATE, createdAt: Date.now() });
    assert.deepEqual(res, { error: "google_failed" });
    const redirects: string[] = [];
    await googleCallback(
      { query: { code: CODE, state: STATE }, session: { connectState: { nonce: STATE, createdAt: Date.now() } } } as unknown as Request,
      { redirect: (url: string) => void redirects.push(url) } as unknown as Response,
    );
    assert.equal(redirects.length, 1);
  });
  setGoogleConnectClient(null);
  assert.ok(connect.filter((e) => e.level === "error").length >= 2);
  noMarkers(connect, "connect failure");

  // token refresh: saving the refreshed tokens fails
  const tokens = await recorded(async () => {
    let auth: any;
    await providerFor(connection.id, (a) => {
      auth = a;
      return {} as any;
    });
    const repo = connectionRepo as any;
    const original = repo.updateTokens;
    repo.updateTokens = async () => {
      throw Object.assign(new Error(`db down ${TOKEN}`), { code: "P1001" });
    };
    try {
      auth.emit("tokens", { access_token: TOKEN, refresh_token: TOKEN });
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      repo.updateTokens = original;
    }
  });
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].level, "error");
  noMarkers(tokens, "token refresh failure");

  // reply: an unexpected failure with mail text in its message
  const reply = await recorded(async () => {
    const original = replyService.toneOf;
    (replyService as any).toneOf = async () => {
      throw new Error(`boom ${SUBJECT} ${BODY} ${SENDER}`);
    };
    const listeners: Record<string, () => void> = {};
    const res = {
      headersSent: false,
      writableFinished: false,
      on: (ev: string, fn: () => void) => void (listeners[ev] = fn),
      status() {
        return this;
      },
      json() {
        return this;
      },
    };
    try {
      await suggestReplyController(
        { params: { id: "m1" }, body: {}, ownedConnection: connection } as unknown as Request,
        res as unknown as Response,
        () => {},
      );
    } finally {
      (replyService as any).toneOf = original;
    }
  });
  assert.equal(reply.length, 1);
  assert.equal(reply[0].level, "error");
  noMarkers(reply, "reply failure");
});

test("logging: standalone logger delegates to console with the same message", async () => {
  const seen: { sink: string; args: unknown[] }[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = (...args: unknown[]) => void seen.push({ sink: "log", args });
  console.warn = (...args: unknown[]) => void seen.push({ sink: "warn", args });
  console.error = (...args: unknown[]) => void seen.push({ sink: "error", args });
  try {
    consoleLogger.info("hello", { a: 1 });
    consoleLogger.warn("careful", { b: 2 });
    consoleLogger.error("broken", { c: 3 });
    consoleLogger.info("bare");
    const child = consoleLogger.child({ module: "shiori" });
    child.info("child line", { d: 4 });
    child.child({ e: 5 }).error("grandchild", { f: 6 });
    child.warn("only the tag");
  } finally {
    Object.assign(console, saved);
  }
  assert.deepEqual(seen, [
    { sink: "log", args: ["hello", { a: 1 }] },
    { sink: "warn", args: ["careful", { b: 2 }] },
    { sink: "error", args: ["broken", { c: 3 }] },
    { sink: "log", args: ["bare"] },
    { sink: "log", args: ["child line", { module: "shiori", d: 4 }] },
    { sink: "error", args: ["grandchild", { module: "shiori", e: 5, f: 6 }] },
    { sink: "warn", args: ["only the tag", { module: "shiori" }] },
  ]);
});

// What a failing request may leave in the log: the error's name and code, never its message (a Prisma, Google or AI message
// can carry query arguments, addresses or tokens).
test("errorHandler: a 500 answers the fixed body and logs no part of the error's message", async () => {
  const { errorHandler } = await import("../middlewares/errorHandler");
  const secret = "SELECT * FROM connections WHERE access_token='s3cr3t-token' for ada@example.test";
  const err = Object.assign(new Error(secret), { code: "P2010", meta: { query: secret } });
  const logged = mock.method(console, "error", () => {});
  let status = 0;
  let body: unknown;
  try {
    errorHandler(
      err,
      {} as never,
      { headersSent: false, status: (s: number) => ((status = s), { json: (b: unknown) => (body = b) }) } as never,
      () => {},
    );
  } finally {
    logged.mock.restore();
  }
  assert.equal(status, 500);
  assert.deepEqual(body, { message: "Something went wrong" });
  assert.ok(logged.mock.callCount() >= 1);
  const text = (v: unknown, seen = new Set<unknown>()): string => {
    if (typeof v === "string") return v;
    if (v === null || typeof v !== "object" || seen.has(v)) return String(v);
    seen.add(v);
    const own = v instanceof Error ? [v.message, v.stack ?? ""] : [];
    return [...own, ...Reflect.ownKeys(v).map((k) => text((v as Record<PropertyKey, unknown>)[k], seen))].join(" ");
  };
  const everything = logged.mock.calls.map((c) => c.arguments.map((a) => text(a)).join(" ")).join("\n");
  assert.ok(!everything.includes("s3cr3t-token") && !everything.includes("ada@example.test"), "the message never reaches the log");
  assert.match(everything, /request failed/);
  assert.match(everything, /P2010/);
});
