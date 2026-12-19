import { test, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db/prisma";
import * as accountRepo from "../repositories/accountRepo";
import * as connectionRepo from "../repositories/connectionRepo";
import { encrypt, decrypt } from "../utils/crypto";
import { GmailProvider } from "../services/providers/gmailProvider";
import { providerFor } from "../services/providers";
import { MessageNotFound, ReconnectRequired } from "../services/providers/types";

// No call here reaches Google: the gmail client is a fake.

type Call = { fn: string; args: any };

const header = (name: string, value: string) => ({ name, value });

const makeFake = (opts: {
  pages?: { ids: string[]; next?: string }[];
  labelsOf?: Record<string, string[]>;
  failWith?: any;
  labels?: { id: string; name: string }[];
} = {}) => {
  const calls: Call[] = [];
  const pages = opts.pages ?? [];
  const fail = () => {
    if (opts.failWith) throw opts.failWith;
  };
  const gmail = {
    users: {
      messages: {
        list: async (args: any) => {
          calls.push({ fn: "list", args });
          fail();
          const idx = args.pageToken ? Number(args.pageToken) : 0;
          const page = pages[idx];
          return {
            data: page
              ? {
                  messages: page.ids.map((id) => ({ id })),
                  nextPageToken: page.next,
                  resultSizeEstimate: 7,
                }
              : { resultSizeEstimate: 7 },
          };
        },
        get: async (args: any) => {
          calls.push({ fn: "get", args });
          fail();
          return {
            data: {
              id: args.id,
              labelIds: opts.labelsOf?.[args.id] ?? ["INBOX", "UNREAD"],
              snippet: `snip-${args.id}`,
              payload: {
                headers: [header("Subject", `subj-${args.id}`), header("From", `from-${args.id}`)],
                parts: [{ body: {} }, { body: { data: Buffer.from("hello body").toString("base64") } }],
              },
            },
          };
        },
        modify: async (args: any) => {
          calls.push({ fn: "modify", args });
          fail();
          return { data: {} };
        },
      },
      labels: {
        list: async () => {
          calls.push({ fn: "labels.list", args: {} });
          fail();
          return { data: { labels: opts.labels ?? [] } };
        },
        create: async (args: any) => {
          calls.push({ fn: "labels.create", args });
          fail();
          return { data: { id: "new-label" } };
        },
      },
    },
  };
  return { gmail: gmail as any, calls };
};

const makeProvider = (opts: Parameters<typeof makeFake>[0] = {}) => {
  const fake = makeFake(opts);
  let reconnects = 0;
  const provider = new GmailProvider(fake.gmail, () => {
    reconnects++;
  });
  return { provider, calls: fake.calls, reconnects: () => reconnects };
};

test("archive returns the original labels and removes exactly INBOX, CATEGORY_PERSONAL, CATEGORY_UPDATES", async () => {
  const { provider, calls } = makeProvider({ labelsOf: { m1: ["INBOX", "STARRED", "CATEGORY_UPDATES"] } });
  const original = await provider.archive("m1");
  assert.deepEqual(original, ["INBOX", "STARRED", "CATEGORY_UPDATES"]);
  const modifies = calls.filter((c) => c.fn === "modify");
  assert.equal(modifies.length, 1);
  assert.deepEqual(modifies[0].args.requestBody, {
    removeLabelIds: ["INBOX", "CATEGORY_PERSONAL", "CATEGORY_UPDATES"],
  });
  assert.equal(modifies[0].args.id, "m1");
});

test("unarchive re-adds exactly the given ids, defaults to INBOX when empty", async () => {
  const a = makeProvider();
  await a.provider.unarchive("m1", ["INBOX", "CATEGORY_UPDATES"]);
  assert.deepEqual(a.calls.find((c) => c.fn === "modify")!.args.requestBody, {
    addLabelIds: ["INBOX", "CATEGORY_UPDATES"],
  });
  const b = makeProvider();
  await b.provider.unarchive("m1", []);
  assert.deepEqual(b.calls.find((c) => c.fn === "modify")!.args.requestBody, { addLabelIds: ["INBOX"] });
});

test("star and unstar touch only the STARRED label", async () => {
  const { provider, calls } = makeProvider();
  await provider.star("m1");
  await provider.unstar("m1");
  const bodies = calls.filter((c) => c.fn === "modify").map((c) => c.args.requestBody);
  assert.deepEqual(bodies, [{ addLabelIds: ["STARRED"] }, { removeLabelIds: ["STARRED"] }]);
});

test("fetchMessages pages through nextPageToken in batches of 50 with the same query and mapping", async () => {
  const { provider, calls } = makeProvider({
    pages: [{ ids: ["a", "b"], next: "1" }, { ids: ["c"] }],
  });
  const start = new Date("2026-01-01T00:00:00Z");
  const end = new Date("2026-01-02T00:00:00Z");
  const batches: any[][] = [];
  for await (const b of provider.fetchMessages({ start, end })) batches.push(b);

  assert.equal(batches.length, 2);
  assert.deepEqual(batches[0], [
    { externalId: "a", subject: "subj-a", sender: "from-a", snippet: "snip-a" },
    { externalId: "b", subject: "subj-b", sender: "from-b", snippet: "snip-b" },
  ]);
  assert.deepEqual(batches[1].map((m) => m.externalId), ["c"]);

  const lists = calls.filter((c) => c.fn === "list");
  assert.equal(lists.length, 2);
  assert.equal(lists[0].args.maxResults, 50);
  assert.equal(lists[0].args.q, `after:${start.getTime() / 1000} before:${end.getTime() / 1000}`);
  assert.equal(lists[0].args.pageToken, undefined);
  assert.equal(lists[1].args.pageToken, "1");
});

test("countMessages returns resultSizeEstimate", async () => {
  const { provider } = makeProvider();
  assert.equal(await provider.countMessages(), 7);
});

test("getMessage extracts headers and the first body part with data", async () => {
  const { provider } = makeProvider();
  const m = await provider.getMessage("m9");
  assert.deepEqual(m, {
    externalId: "m9",
    subject: "subj-m9",
    from: "from-m9",
    body: "hello body",
    snippet: "snip-m9",
  });
});

test("ensureLabel reuses a label case-insensitively and creates when missing", async () => {
  const a = makeProvider({ labels: [{ id: "L1", name: "Work" }] });
  assert.equal(await a.provider.ensureLabel("work"), "L1");
  assert.equal(a.calls.filter((c) => c.fn === "labels.create").length, 0);
  const b = makeProvider();
  assert.equal(await b.provider.ensureLabel("Work"), "new-label");
});

test("applyLabel adds the label id", async () => {
  const { provider, calls } = makeProvider();
  await provider.applyLabel("m1", "L1");
  assert.deepEqual(calls.find((c) => c.fn === "modify")!.args.requestBody, { addLabelIds: ["L1"] });
});

test("invalid_grant becomes ReconnectRequired and fires the callback", async () => {
  const err = Object.assign(new Error("invalid_grant"), { response: { data: { error: "invalid_grant" } } });
  const { provider, reconnects } = makeProvider({ failWith: err });
  await assert.rejects(() => provider.countMessages(), ReconnectRequired);
  assert.equal(reconnects(), 1);
  // Also for the streaming fetch.
  await assert.rejects(async () => {
    for await (const _ of provider.fetchMessages({ start: new Date(0), end: new Date() }));
  }, ReconnectRequired);
});

test("a 401 becomes ReconnectRequired; other errors pass through untouched", async () => {
  const a = makeProvider({ failWith: Object.assign(new Error("Unauthorized"), { code: 401 }) });
  await assert.rejects(() => a.provider.star("m1"), ReconnectRequired);
  const boom = Object.assign(new Error("boom"), { code: 500 });
  const b = makeProvider({ failWith: boom });
  await assert.rejects(() => b.provider.star("m1"), (e) => e === boom);
  assert.equal(b.reconnects(), 0);
});

test("a 404 becomes MessageNotFound without flagging the connection", async () => {
  const p = makeProvider({ failWith: Object.assign(new Error("Requested entity was not found."), { code: 404 }) });
  await assert.rejects(() => p.provider.archive("gone"), MessageNotFound);
  await assert.rejects(() => p.provider.getMessage("gone"), MessageNotFound);
  assert.equal(p.reconnects(), 0);
});

test("a failing onReconnectRequired callback never masks ReconnectRequired", async () => {
  const fake = makeFake({ failWith: Object.assign(new Error("x"), { code: 401 }) });
  const provider = new GmailProvider(fake.gmail, async () => {
    throw new Error("db down");
  });
  await assert.rejects(() => provider.countMessages(), ReconnectRequired);
});

const reconnectCases: [string, any][] = [
  ["message-only invalid_grant", new Error("invalid_grant: Token has been expired or revoked")],
  ["response-only invalid_grant", { response: { data: { error: "invalid_grant" } } }],
  ["{status:401}", { status: 401 }],
  ["{response:{status:401}}", { response: { status: 401 } }],
  ['string code "401"', { code: "401" }],
];
for (const [name, failWith] of reconnectCases) {
  test(`reconnect detection: ${name}`, async () => {
    const { provider, reconnects } = makeProvider({ failWith });
    await assert.rejects(() => provider.countMessages(), ReconnectRequired);
    assert.equal(reconnects(), 1);
  });
}

test("ensureLabel handles a 409 race using any status field, then finds the label", async () => {
  for (const status of [{ code: 409 }, { code: "409" }, { status: 409 }, { response: { status: 409 } }]) {
    const fake = makeFake();
    let listed = 0;
    fake.gmail.users.labels.list = async () => ({
      data: { labels: listed++ === 0 ? [] : [{ id: "RACE", name: "Work" }] },
    });
    fake.gmail.users.labels.create = async () => {
      throw Object.assign(new Error("exists"), status);
    };
    const provider = new GmailProvider(fake.gmail);
    assert.equal(await provider.ensureLabel("work"), "RACE");
  }
});

test("getMessage decodes base64url bodies containing - and _", async () => {
  const text = "??>>~~ na\u00efve caf\u00e9 ??? ~~>>";
  const encoded = Buffer.from(text).toString("base64url");
  assert.ok(/[-_]/.test(encoded), "fixture must contain - or _");
  const fake = makeFake();
  fake.gmail.users.messages.get = async () => ({
    data: { snippet: "s", payload: { headers: [], body: { data: encoded } } },
  });
  const m = await new GmailProvider(fake.gmail).getMessage("x");
  assert.equal(m.body, text);
});

test("no method logs anything", async () => {
  const logged: unknown[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  console.log = console.error = console.warn = console.info = (...a: unknown[]) => void logged.push(a);
  try {
    const { provider } = makeProvider({ pages: [{ ids: ["a"] }] });
    await provider.countMessages();
    await provider.getMessage("a");
    await provider.archive("a");
    await provider.unarchive("a", ["INBOX"]);
    await provider.star("a");
    await provider.unstar("a");
    await provider.applyLabel("a", "L");
    await provider.ensureLabel("x");
    for await (const _ of provider.fetchMessages({ start: new Date(0), end: new Date() }));
  } finally {
    Object.assign(console, orig);
  }
  assert.deepEqual(logged, []);
});

// ---------- providerFor (needs the dev database) ----------

const run = `t${Date.now()}`;

after(async () => {
  await prisma.account.deleteMany({ where: { displayName: { startsWith: run } } });
  await prisma.$disconnect();
});

const makeConn = async (name: string) => {
  const account = await accountRepo.create({ displayName: `${run}-${name}` });
  const conn = await connectionRepo.createGmail(account.id, {
    address: `${run}-${name}@test.local`,
    providerAccountId: `${run}-${name}@test.local`,
    accessToken: encrypt("access"),
    refreshToken: encrypt("refresh"),
  });
  return conn;
};

test("providerFor: unknown connection is a plain 'Connection not found' error", async () => {
  await assert.rejects(
    () => providerFor("00000000-0000-4000-8000-000000000000"),
    (e: Error) => e.message === "Connection not found" && !(e instanceof ReconnectRequired),
  );
});

test("providerFor refuses a needs_reconnect connection", async () => {
  const conn = await makeConn("refuse");
  await connectionRepo.markNeedsReconnect(conn.id);
  await assert.rejects(() => providerFor(conn.id), ReconnectRequired);
});

test("providerFor marks the connection needs_reconnect on invalid_grant", async () => {
  const conn = await makeConn("grant");
  const err = Object.assign(new Error("invalid_grant"), { response: { data: { error: "invalid_grant" } } });
  const fake = makeFake({ failWith: err });
  const provider = await providerFor(conn.id, () => fake.gmail);
  await assert.rejects(() => provider.countMessages(), ReconnectRequired);
  const after = await connectionRepo.findById(conn.id);
  assert.equal(after!.status, "needs_reconnect");
});

// ---------- providerFor token persistence ----------

const tick = () => new Promise((r) => setTimeout(r, 300));

// Builds a provider through providerFor and hands back the OAuth2 client so tests can emit `tokens`.
const withClient = async (connectionId: string) => {
  let client: any;
  await providerFor(connectionId, (auth) => {
    client = auth;
    return makeFake().gmail;
  });
  return client;
};

const captureLogs = () => {
  const logged: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...a: unknown[]) => void logged.push(JSON.stringify(a));
  return {
    logged,
    restore: () => Object.assign(console, orig),
  };
};

test("tokens event: access token is stored encrypted; refresh token kept when absent", async () => {
  const conn = await makeConn("tok1");
  const client = await withClient(conn.id);
  client.emit("tokens", { access_token: "NEW-ACCESS" });
  await tick();
  const row = (await connectionRepo.findById(conn.id))!;
  assert.notEqual(row.accessToken, "NEW-ACCESS");
  assert.ok(!row.accessToken.includes("NEW-ACCESS"));
  assert.equal(decrypt(row.accessToken), "NEW-ACCESS");
  assert.equal(decrypt(row.refreshToken), "refresh");
});

test("tokens event: a new refresh token replaces the old one, encrypted", async () => {
  const conn = await makeConn("tok2");
  const client = await withClient(conn.id);
  client.emit("tokens", { access_token: "A2", refresh_token: "NEW-REFRESH" });
  await tick();
  const row = (await connectionRepo.findById(conn.id))!;
  assert.notEqual(row.refreshToken, "NEW-REFRESH");
  assert.equal(decrypt(row.refreshToken), "NEW-REFRESH");
  assert.equal(decrypt(row.accessToken), "A2");
});

test("tokens event after the connection was deleted is swallowed silently", async () => {
  const conn = await makeConn("tok3");
  const client = await withClient(conn.id);
  await connectionRepo.remove(conn.accountId, conn.id);
  const logs = captureLogs();
  try {
    client.emit("tokens", { access_token: "SECRET-ACCESS", refresh_token: "SECRET-REFRESH" });
    await tick();
  } finally {
    logs.restore();
  }
  assert.deepEqual(logs.logged, []);
});

test("tokens event: other persistence errors are logged without any token value", async () => {
  const conn = await makeConn("tok4");
  const client = await withClient(conn.id);
  const repo = connectionRepo as any;
  const original = repo.updateTokens;
  repo.updateTokens = async () => {
    throw Object.assign(new Error("db down SECRET-ACCESS"), { code: "P1001" });
  };
  const logs = captureLogs();
  try {
    client.emit("tokens", { access_token: "SECRET-ACCESS", refresh_token: "SECRET-REFRESH" });
    await tick();
  } finally {
    logs.restore();
    repo.updateTokens = original;
  }
  assert.equal(logs.logged.length, 1);
  assert.ok(!logs.logged[0].includes("SECRET"));
});
