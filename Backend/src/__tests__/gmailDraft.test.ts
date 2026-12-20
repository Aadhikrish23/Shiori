import { test } from "node:test";
import assert from "node:assert/strict";
import type { gmail_v1 } from "googleapis";
import { GmailProvider } from "../services/providers/gmailProvider";
import { buildReplyMime, encodeSubject } from "../services/providers/gmailReplyMime";
import { extractAddress, isValidAddress, replySubject } from "../utils/replyText";
import {
  DraftNotSupported,
  MessageNotFound,
  NoReplyAddress,
  ReconnectRequired,
} from "../services/providers/types";

// No call here reaches Google: the gmail client is a fake that records what it was asked.

type Call = { fn: string; args: any };
type H = { name: string; value: string };

const h = (name: string, value: string): H => ({ name, value });

const makeFake = (
  opts: {
    headers?: H[];
    threadId?: string;
    getError?: any;
    createError?: any;
    updateError?: any;
  } = {},
) => {
  const calls: Call[] = [];
  const gmail = {
    users: {
      messages: {
        get: async (args: any) => {
          calls.push({ fn: "get", args });
          if (opts.getError) throw opts.getError;
          return {
            data: {
              id: args.id,
              threadId: opts.threadId ?? "thread-1",
              snippet: "snip",
              payload: {
                headers: opts.headers ?? [
                  h("From", "Sender <sender@x.test>"),
                  h("Reply-To", "reply@x.test"),
                  h("Subject", "Hello"),
                  h("Message-ID", "<orig@x.test>"),
                  h("References", "<old1@x.test> <old2@x.test>"),
                ],
                parts: [{ body: { data: Buffer.from("hello body").toString("base64") } }],
              },
            },
          };
        },
      },
      drafts: {
        create: async (args: any) => {
          calls.push({ fn: "create", args });
          if (opts.createError) throw opts.createError;
          return { data: { id: "draft-1", message: { id: "msg-d1", threadId: args.requestBody.message.threadId } } };
        },
        update: async (args: any) => {
          calls.push({ fn: "update", args });
          if (opts.updateError) throw opts.updateError;
          return { data: { id: args.id, message: { id: "msg-d2", threadId: args.requestBody.message.threadId } } };
        },
      },
    },
  } as unknown as gmail_v1.Gmail;
  return { gmail, calls };
};

// Decodes the `raw` the provider sent: headers (unfolded, RFC 2047 words kept), raw header lines and the body text.
const decodeRaw = (raw: string) => {
  const text = Buffer.from(raw, "base64url").toString("utf-8");
  const sep = text.indexOf("\r\n\r\n");
  assert.ok(sep > 0, "headers and body are separated by a blank line");
  const headerBlock = text.slice(0, sep);
  const bodyB64 = text.slice(sep + 4);
  const rawLines = headerBlock.split("\r\n");
  const unfolded = headerBlock.replace(/\r\n[ \t]+/g, " ").split("\r\n");
  const headers = new Map<string, string>();
  const names: string[] = [];
  for (const line of unfolded) {
    const i = line.indexOf(":");
    names.push(line.slice(0, i));
    headers.set(line.slice(0, i).toLowerCase(), line.slice(i + 1).trim());
  }
  const body = Buffer.from(bodyB64.replace(/\r\n/g, ""), "base64").toString("utf-8");
  return { text, headers, names, rawLines, body };
};

// Decodes a header value made of RFC 2047 B words back to text.
const decodeWords = (value: string) =>
  value
    .split(/\s+/)
    .map((w) => {
      const m = w.match(/^=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=$/);
      return m ? Buffer.from(m[1], "base64").toString("utf-8") : w;
    })
    .join("");

const sentRaw = (calls: Call[]) => {
  const c = calls.find((x) => x.fn === "create" || x.fn === "update")!;
  return decodeRaw(c.args.requestBody.message.raw);
};

// ---------- capabilities and unchanged reading ----------

test("capabilities: gmail can draft", () => {
  const { gmail } = makeFake();
  assert.deepEqual(new GmailProvider(gmail).capabilities, { canDraft: true });
});

test("getMessage still works unchanged", async () => {
  const { gmail } = makeFake();
  const m = await new GmailProvider(gmail).getMessage("abc");
  assert.equal(m.subject, "Hello");
  assert.equal(m.body, "hello body");
});

// ---------- create ----------

test("create: metadata get, then one drafts.create in the original thread with a correct raw message", async () => {
  const { gmail, calls } = makeFake({ threadId: "T-77" });
  const out = await new GmailProvider(gmail, undefined, "me@box.test").saveReplyDraft!("m1", {
    body: "Thanks, see you Monday.\nBest",
  });

  assert.deepEqual(
    calls.map((c) => c.fn),
    ["get", "create"],
  );
  const get = calls[0].args;
  assert.equal(get.userId, "me");
  assert.equal(get.id, "m1");
  assert.equal(get.format, "metadata");
  assert.deepEqual(get.metadataHeaders, ["From", "Reply-To", "Subject", "Message-ID", "References"]);

  const create = calls[1].args;
  assert.equal(create.userId, "me");
  assert.equal(create.requestBody.message.threadId, "T-77");

  const d = decodeRaw(create.requestBody.message.raw);
  assert.equal(d.headers.get("to"), "reply@x.test");
  assert.equal(d.headers.get("subject"), "Re: Hello");
  assert.equal(d.headers.get("in-reply-to"), "<orig@x.test>");
  assert.equal(d.headers.get("references"), "<old1@x.test> <old2@x.test> <orig@x.test>");
  assert.equal(d.headers.get("mime-version"), "1.0");
  assert.equal(d.headers.get("content-type"), 'text/plain; charset="UTF-8"');
  assert.equal(d.headers.get("content-transfer-encoding"), "base64");
  assert.equal(d.body, "Thanks, see you Monday.\r\nBest");

  assert.deepEqual(out, {
    draftId: "draft-1",
    openUrl: "https://mail.google.com/mail/?authuser=me%40box.test#drafts?compose=msg-d1",
    to: "reply@x.test",
    updated: false,
  });
});

test("no From header, no Cc, no Bcc", async () => {
  const { gmail, calls } = makeFake();
  await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "ok" });
  const d = sentRaw(calls);
  for (const n of ["from", "cc", "bcc"]) assert.equal(d.headers.has(n), false, n);
});

test("draft raw holds only the reply text", async () => {
  const { gmail, calls } = makeFake();
  await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "Just this." });
  const d = sentRaw(calls);
  assert.equal(d.body, "Just this.");
  assert.ok(!d.text.includes("hello body"), "the original body is not quoted");
  assert.ok(!d.text.includes("snip"));
});

// ---------- addressing ----------

test("To falls back to From when Reply-To is absent", async () => {
  const { gmail, calls } = makeFake({
    headers: [h("From", "Pat <pat@x.test>"), h("Subject", "S")],
  });
  const out = await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" });
  assert.equal(out.to, "pat@x.test");
  assert.equal(sentRaw(calls).headers.get("to"), "pat@x.test");
});

test('"Doe, John" <j@x.test> gives j@x.test', async () => {
  const { gmail } = makeFake({ headers: [h("Reply-To", '"Doe, John" <j@x.test>'), h("Subject", "S")] });
  assert.equal((await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" })).to, "j@x.test");
});

test('Reply-To "a@x.test, b@x.test" gives a@x.test', async () => {
  const { gmail } = makeFake({ headers: [h("Reply-To", "a@x.test, b@x.test"), h("Subject", "S")] });
  assert.equal((await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" })).to, "a@x.test");
});

test("no valid address throws NoReplyAddress and calls drafts.create zero times", async () => {
  const { gmail, calls } = makeFake({
    headers: [h("From", "undisclosed-recipients:;"), h("Reply-To", "not an address"), h("Subject", "S")],
  });
  await assert.rejects(new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" }), NoReplyAddress);
  assert.equal(calls.filter((c) => c.fn === "create" || c.fn === "update").length, 0);
});

test("extractAddress: forms and rejects", () => {
  assert.equal(extractAddress("a@x.test"), "a@x.test");
  assert.equal(extractAddress("Name <a@x.test>"), "a@x.test");
  assert.equal(extractAddress('"Quoted, Name" <a@x.test>, b@x.test'), "a@x.test");
  assert.equal(extractAddress("Doe, John <j@x.test>"), "j@x.test");
  assert.equal(extractAddress("A@X.test"), "A@X.test");
  assert.equal(extractAddress(""), null);
  assert.equal(extractAddress("no-at-sign"), null);
  assert.equal(extractAddress("a@b"), null, "needs a dot in the domain part");
  assert.equal(extractAddress("a@x.test Bcc: evil@x.test"), null);
  assert.equal(extractAddress(`${"a".repeat(250)}@x.test`), null, "over 254 chars");
});

// ---------- headers ----------

test("header names match case-insensitively (Message-Id, message-id)", async () => {
  const { gmail, calls } = makeFake({
    headers: [
      h("FROM", "pat@x.test"),
      h("reply-to", "rt@x.test"),
      h("SUBJECT", "Case"),
      h("Message-Id", "<MixedCase@x.test>"),
      h("references", "<r1@x.test>"),
    ],
  });
  await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" });
  const d = sentRaw(calls);
  assert.equal(d.headers.get("to"), "rt@x.test");
  assert.equal(d.headers.get("subject"), "Re: Case");
  assert.equal(d.headers.get("in-reply-to"), "<MixedCase@x.test>");
  assert.equal(d.headers.get("references"), "<r1@x.test> <MixedCase@x.test>");

  const lower = makeFake({ headers: [h("From", "p@x.test"), h("message-id", "<lower@x.test>")] });
  await new GmailProvider(lower.gmail).saveReplyDraft!("m1", { body: "b" });
  assert.equal(sentRaw(lower.calls).headers.get("in-reply-to"), "<lower@x.test>");
});

test("missing Message-ID: no In-Reply-To or References, threadId still set", async () => {
  const { gmail, calls } = makeFake({
    headers: [h("From", "p@x.test"), h("Subject", "S"), h("References", "<old@x.test>")],
    threadId: "T-9",
  });
  await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" });
  const d = sentRaw(calls);
  assert.equal(d.headers.has("in-reply-to"), false);
  assert.equal(d.headers.has("references"), false);
  assert.equal(calls.find((c) => c.fn === "create")!.args.requestBody.message.threadId, "T-9");
});

test("References keeps the last 10 valid ids", async () => {
  const refs = Array.from({ length: 14 }, (_, i) => `<r${i}@x.test>`).join(" ");
  const { gmail, calls } = makeFake({
    headers: [h("From", "p@x.test"), h("Message-ID", "<me@x.test>"), h("References", `${refs} garbage <bad id>`)],
  });
  await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" });
  const ids = sentRaw(calls).headers.get("references")!.split(" ");
  assert.equal(ids.length, 10);
  assert.equal(ids[ids.length - 1], "<me@x.test>");
  assert.equal(ids[0], "<r5@x.test>");
});

// ---------- replySubject / encodeSubject ----------

test("replySubject", () => {
  assert.equal(replySubject("Hello"), "Re: Hello");
  assert.equal(replySubject("Re: Hello"), "Re: Hello");
  assert.equal(replySubject("RE: re:  AW: Hello"), "Re: Hello");
  assert.equal(replySubject("Sv: Antw: Hello"), "Re: Hello");
  assert.equal(replySubject(""), "Re:");
  assert.equal(replySubject("Re:"), "Re:");
  assert.equal(replySubject("Reunion"), "Re: Reunion");
  const long = replySubject("x".repeat(400));
  assert.equal(long.length, 300);
  assert.ok(long.startsWith("Re: x"));
  assert.equal(replySubject("Line one\r\nBcc: z@x.test\nmore"), "Re: Line one Bcc: z@x.test more");
});

for (const [name, subject] of [
  ["Japanese", "お問い合わせありがとうございます。ご確認のほどよろしくお願いいたします"],
  ["Hindi", "नमस्ते, आपकी बैठक कल सुबह दस बजे तय हुई है कृपया पुष्टि करें"],
  ["emoji", "Party 🎉🎂🥳 tonight 🍰🍾 — bring friends 👨‍👩‍👧‍👦"],
  ["300 Japanese chars", "あ".repeat(300)],
] as const) {
  test(`non-ASCII subject (${name}) becomes encoded words: ASCII, lines <= 78, decodes back`, async () => {
    const { gmail, calls } = makeFake({
      headers: [h("From", "p@x.test"), h("Subject", subject)],
    });
    await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" });
    const d = sentRaw(calls);
    for (const line of d.rawLines) {
      assert.ok(/^[\x20-\x7E]*$/.test(line), `ASCII line: ${line}`);
      assert.ok(line.length <= 78, `line length ${line.length}: ${line}`);
    }
    const value = d.headers.get("subject")!;
    for (const w of value.split(/\s+/)) {
      if (w.startsWith("=?")) {
        assert.ok(w.length <= 75, `word length ${w.length}`);
        assert.ok(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/.test(w));
      }
    }
    assert.equal(decodeWords(value), replySubject(subject));
  });
}

test("encodeSubject leaves printable ASCII alone and splits on code points", () => {
  assert.equal(encodeSubject("Re: Hello, world!"), "Re: Hello, world!");
  const enc = encodeSubject("🎉".repeat(40));
  const words = enc.split("\r\n ");
  assert.ok(words.length > 1);
  for (const w of words) {
    assert.ok(w.length <= 75);
    const m = w.match(/^=\?UTF-8\?B\?(.+)\?=$/)!;
    const text = Buffer.from(m[1], "base64").toString("utf-8");
    assert.ok(!text.includes("\uFFFD"), "no split inside a code point");
  }
  assert.equal(decodeWords(enc.replace(/\r\n /g, " ")), "🎉".repeat(40));
});

test("body with non-ASCII, CRLF and 5000 characters round-trips through the base64 body", async () => {
  const body = ("नमस्ते こんにちは 🎉 line\r\nnext line\n" + "z".repeat(60) + "\n").repeat(60);
  assert.ok(body.length >= 5000);
  const { gmail, calls } = makeFake();
  await new GmailProvider(gmail).saveReplyDraft!("m1", { body });
  const d = decodeRaw(calls.find((c) => c.fn === "create")!.args.requestBody.message.raw);
  assert.equal(d.body, body.replace(/\r\n|\r|\n/g, "\r\n"));
  // base64 lines wrapped at 76
  const b64Lines = d.text.slice(d.text.indexOf("\r\n\r\n") + 4).split("\r\n");
  assert.ok(b64Lines.every((l) => l.length <= 76));
});

test("buildReplyMime refuses a bad address and drops bad ids", () => {
  assert.throws(() => buildReplyMime({ to: "a@x.test\r\nBcc: e@x.test", subject: "s", body: "b" }), NoReplyAddress);
  const raw = buildReplyMime({
    to: "a@x.test",
    subject: "s",
    body: "b",
    inReplyTo: "<a@b>\r\nX: y",
    references: ["<ok@x.test>", "<bad id>"],
  });
  assert.ok(!raw.includes("In-Reply-To"));
  assert.ok(raw.includes("References: <ok@x.test>\r\n"));
  assert.ok(raw.includes("\r\n\r\n"));
  assert.ok(!/[^\r]\n/.test(raw), "only CRLF line ends");
});

// ---------- header injection ----------

test("header injection: CR/LF in Reply-To, Message-ID and Subject adds no header lines", async () => {
  const { gmail, calls } = makeFake({
    headers: [
      h("From", "Sender <sender@x.test>"),
      h("Reply-To", "a@x.test\r\nBcc: evil@x.test"),
      h("Message-ID", "<a@b>\r\nX: y"),
      h("References", "<r1@x.test>\r\nX-Evil: 1"),
      h("Subject", "Hi\r\nBcc: z@x.test"),
    ],
  });
  const out = await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" });
  assert.equal(out.to, "sender@x.test", "the injected Reply-To is not an address; From is used");
  const d = sentRaw(calls);
  assert.deepEqual(d.names, [
    "To",
    "Subject",
    "MIME-Version",
    "Content-Type",
    "Content-Transfer-Encoding",
  ]);
  assert.ok(!d.text.includes("evil"));
  assert.ok(!/\r\nBcc:/i.test(d.text));
  assert.equal(d.headers.get("subject"), "Re: Hi Bcc: z@x.test");
});

// ---------- update ----------

test("update: with existingDraftId one drafts.update, zero creates, updated=true", async () => {
  const { gmail, calls } = makeFake({ threadId: "T-5" });
  const out = await new GmailProvider(gmail, undefined, "me@box.test").saveReplyDraft!(
    "m1",
    { body: "second version" },
    "draft-old",
  );
  assert.deepEqual(
    calls.map((c) => c.fn),
    ["get", "update"],
  );
  const u = calls[1].args;
  assert.equal(u.userId, "me");
  assert.equal(u.id, "draft-old");
  assert.equal(u.requestBody.id, "draft-old");
  assert.equal(u.requestBody.message.threadId, "T-5");
  assert.equal(decodeRaw(u.requestBody.message.raw).body, "second version");
  assert.equal(out.draftId, "draft-old");
  assert.equal(out.updated, true);
  assert.ok(out.openUrl!.endsWith("#drafts?compose=msg-d2"));
});

test("update 404 falls back to create and returns the new id with updated=false", async () => {
  const { gmail, calls } = makeFake({ updateError: Object.assign(new Error("Requested entity was not found."), { code: 404 }) });
  const out = await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" }, "gone");
  assert.deepEqual(
    calls.map((c) => c.fn),
    ["get", "update", "create"],
  );
  assert.equal(out.draftId, "draft-1");
  assert.equal(out.updated, false);
});

test("update with a non-404 error is not swallowed", async () => {
  const { gmail, calls } = makeFake({ updateError: Object.assign(new Error("boom"), { code: 500 }) });
  await assert.rejects(new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" }, "d"), /boom/);
  assert.equal(calls.filter((c) => c.fn === "create").length, 0);
});

test("openUrl is https://mail.google.com/mail/?authuser=<encoded address>#drafts?compose=<draft message id>", async () => {
  const { gmail } = makeFake();
  const out = await new GmailProvider(gmail, undefined, "first.last+tag@box.test").saveReplyDraft!("m1", { body: "b" });
  assert.equal(
    out.openUrl,
    `https://mail.google.com/mail/?authuser=${encodeURIComponent("first.last+tag@box.test")}#drafts?compose=msg-d1`,
  );
});

// ---------- errors ----------

test("401/invalid_grant on the metadata call or on create becomes ReconnectRequired and marks the connection once", async () => {
  for (const [where, err] of [
    ["metadata", { getError: Object.assign(new Error("x"), { code: 401 }) }],
    ["create", { createError: Object.assign(new Error("invalid_grant"), { response: { data: { error: "invalid_grant" } } }) }],
    ["update", { updateError: Object.assign(new Error("x"), { code: 401 }) }],
  ] as const) {
    const { gmail } = makeFake(err);
    let marked = 0;
    const provider = new GmailProvider(gmail, () => {
      marked++;
    });
    await assert.rejects(
      provider.saveReplyDraft!("m1", { body: "b" }, where === "update" ? "d1" : undefined),
      ReconnectRequired,
      where,
    );
    assert.equal(marked, 1, where);
  }
});

test("404 on the metadata call becomes MessageNotFound", async () => {
  const { gmail, calls } = makeFake({ getError: Object.assign(new Error("nf"), { code: 404 }) });
  await assert.rejects(new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" }), MessageNotFound);
  assert.equal(calls.filter((c) => c.fn === "create").length, 0);
});

test("DraftNotSupported and NoReplyAddress are distinct named errors", () => {
  assert.equal(new DraftNotSupported().name, "DraftNotSupported");
  assert.equal(new NoReplyAddress().name, "NoReplyAddress");
});

// Like decodeWords but keeps the spaces of plain ASCII values (whitespace between two encoded words is dropped).
const decodeValue = (value: string) =>
  value
    .replace(/(=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=)\s+(?==\?UTF-8\?B\?)/g, "$1")
    .replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g, (_m, b64: string) => Buffer.from(b64, "base64").toString("utf-8"));

// ---------- review minors: addresses ----------

test("extractAddress: strict address pattern", () => {
  for (const bad of [
    "a@x..test",
    ".a@x.test",
    "a.@x.test",
    "a..b@x.test",
    "a@.x.test",
    "a@x.test.",
    "a@x.test..",
    "a:b@x.test",
    "a\\b@x.test",
    "a@x:y.test",
    "a@x.te\\st",
  ]) {
    assert.equal(extractAddress(bad), null, bad);
    assert.equal(isValidAddress(bad), false, bad);
  }
  for (const good of ["a.b@x.test", "a+tag@sub.x.test", "first_last-1@x-y.test", "a@x.test"]) {
    assert.equal(extractAddress(good), good, good);
  }
});

test("extractAddress: a quoted address-like display name is never the address", () => {
  assert.equal(extractAddress('"a@evil.test" <b@x.test>'), "b@x.test");
  assert.equal(extractAddress('"a@evil.test"<b@x.test>'), "b@x.test");
  assert.equal(extractAddress('"a@evil.test"'), null);
});

test("extractAddress: a list gives the first valid entry", () => {
  assert.equal(extractAddress("<a@x.test>, <b@y.test>"), "a@x.test");
  assert.equal(extractAddress("not an address, b@y.test"), "b@y.test");
  assert.equal(extractAddress("A <a@x..test>, B <b@y.test>"), "b@y.test");
});

test("extractAddress: group syntax is rejected", () => {
  assert.equal(extractAddress("undisclosed-recipients:;"), null);
  assert.equal(extractAddress("Team: a@x.test, b@y.test;"), null);
  assert.equal(extractAddress("Team: <a@x.test>;"), null);
  assert.equal(extractAddress("Team: <a@x.test>, <b@y.test>;"), null);
  assert.equal(extractAddress("a@x.test, Team: b@y.test;"), "a@x.test", "entries before the group still count");
  assert.equal(extractAddress('"Team: x" <a@x.test>'), "a@x.test", "a colon inside quotes is not a group");
});

test("extractAddress: comments are stripped first and the last <angle> group wins", () => {
  assert.equal(extractAddress("Name (x <e@evil.test>) <real@x.test>"), "real@x.test");
  assert.equal(extractAddress("Bob <e@evil.test> <real@x.test>"), "real@x.test");
  assert.equal(extractAddress("(comment) real@x.test"), "real@x.test");
  assert.equal(extractAddress("real@x.test (a comment, with a comma)"), "real@x.test");
  assert.equal(extractAddress("(a (nested <e@evil.test>) b) <real@x.test>"), "real@x.test");
  assert.equal(extractAddress("(esc \\) <e@evil.test>) <real@x.test>"), "real@x.test", "escaped paren stays in the comment");
  assert.equal(extractAddress('"Name (" <real@x.test>'), "real@x.test", "a paren inside quotes starts no comment");
  assert.equal(extractAddress('"Name )" <real@x.test> (c)'), "real@x.test");
  assert.equal(extractAddress("Name (unterminated <e@evil.test>"), null, "an unbalanced comment swallows the rest");
  assert.equal(extractAddress("a(c)b@x.test"), null, "a comment is a separator, never glued");
});

test("extractAddress: escaped quotes stay inside the quoted name", () => {
  assert.equal(extractAddress('"He said \\"<e@evil.test>\\"" <real@x.test>'), "real@x.test");
  assert.equal(extractAddress('"back\\\\slash" <real@x.test>'), "real@x.test", "an escaped backslash does not escape the closing quote");
  assert.equal(extractAddress('"unterminated <real@x.test>'), null, "an unterminated quote is malformed");
  assert.equal(extractAddress('"a\\"@evil.test <real@x.test>'), null, "the quote never closes");
});

// ---------- review minors: line separators and NUL ----------

const SEPARATORS: [string, string][] = [
  ["U+2028", "\u2028"],
  ["U+2029", "\u2029"],
  ["U+0085", "\u0085"],
  ["NUL", "\0"],
];

for (const [name, ch] of SEPARATORS) {
  test(`${name} in From, Reply-To, Subject, Message-ID and References never reaches the output`, async () => {
    const { gmail, calls } = makeFake({
      headers: [
        h("From", `Sen${ch}der <sender@x.test>`),
        h("Reply-To", `ok@x.test${ch}Bcc: e@x.test`),
        h("Subject", `Hi${ch}Bcc: z@x.test`),
        h("Message-ID", `<a@b${ch}X: y>`),
        h("References", `<r1@x.test> <r2${ch}@x.test> <r3@x.test${ch}X: y>`),
      ],
    });
    const out = await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" });
    assert.equal(out.to, "sender@x.test", "the injected Reply-To is no address; From is used");
    const d = sentRaw(calls);
    assert.ok(!d.text.includes(ch), "raw message");
    assert.ok(!decodeValue(d.headers.get("subject")!).includes(ch), "decoded subject");
    assert.equal(decodeValue(d.headers.get("subject")!), "Re: Hi Bcc: z@x.test");
    assert.ok(!d.text.includes("evil"), "no injected address");
    assert.equal(d.headers.has("in-reply-to"), false, "bad Message-ID dropped");
    assert.equal(d.headers.has("references"), false, "no usable Message-ID, so no References either");
    assert.deepEqual(d.names, ["To", "Subject", "MIME-Version", "Content-Type", "Content-Transfer-Encoding"]);
  });

  test(`${name} in replySubject, encodeSubject and buildReplyMime is a space`, () => {
    assert.equal(replySubject(`a${ch}b`), "Re: a b");
    assert.equal(decodeValue(encodeSubject(`a${ch}b`)), "a b");
    const raw = buildReplyMime({ to: "a@x.test", subject: `a${ch}b`, body: "x" });
    assert.ok(!raw.includes(ch));
    assert.ok(!decodeValue(raw.split("\r\n")[1].replace(/^Subject: /, "")).includes(ch));
  });
}

test("encodeSubject and buildReplyMime called directly with CR/LF in the subject add no header lines", () => {
  const evil = "Hi\r\nBcc: z@x.test\nX-Evil: 1\rmore";
  assert.equal(encodeSubject(evil), "Hi Bcc: z@x.test X-Evil: 1 more");
  const raw = buildReplyMime({ to: "a@x.test", subject: evil, body: "b" });
  const headerBlock = raw.slice(0, raw.indexOf("\r\n\r\n"));
  assert.deepEqual(
    headerBlock.split("\r\n").map((l) => l.split(":")[0]),
    ["To", "Subject", "MIME-Version", "Content-Type", "Content-Transfer-Encoding"],
  );
  const uni = buildReplyMime({ to: "a@x.test", subject: `${evil} \u3042`, body: "b" });
  const uniBlock = uni.slice(0, uni.indexOf("\r\n\r\n"));
  for (const line of uniBlock.split("\r\n")) assert.ok(/^[\x20-\x7E]*$/.test(line), line);
  assert.ok(!/\r\n(Bcc|X-Evil):/i.test(uniBlock));
});

// ---------- review minors: folding and the subject cap ----------

test("References folds so every physical line is at most 78 columns (raw output, 10 ids)", () => {
  const ids = Array.from({ length: 10 }, (_, i) => `<ref-${i}-${"k".repeat(24)}@mail.example.test>`);
  const raw = buildReplyMime({ to: "a@x.test", subject: "s", body: "b", references: ids });
  const headerBlock = raw.slice(0, raw.indexOf("\r\n\r\n"));
  const lines = headerBlock.split("\r\n");
  const start = lines.findIndex((l) => l.startsWith("References:"));
  assert.ok(start >= 0);
  const refLines: string[] = [lines[start]];
  for (let i = start + 1; i < lines.length && /^[ \t]/.test(lines[i]); i++) refLines.push(lines[i]);
  assert.ok(refLines.length > 1, "folded onto several lines");
  for (const l of lines) assert.ok(l.length <= 78, `${l.length}: ${l}`);
  assert.equal(refLines.join("").replace(/^References:/, "").replace(/\s+/g, "").split(">").filter(Boolean).length, 10);
  assert.equal(refLines.join(" ").replace(/^References:\s*/, "").replace(/\s+/g, " "), ids.join(" "));
});

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

test("subject cap cuts by code point: an emoji at the boundary is kept whole or dropped, never split", async () => {
  // "Re: " is 4 code points, so 296 x leaves room for exactly 0 more; 295 x then an emoji ends on point 300.
  const exact = replySubject("x".repeat(295) + "\u{1F389}");
  assert.equal(Array.from(exact).length, 300);
  assert.ok(exact.endsWith("\u{1F389}"));
  assert.ok(!LONE_SURROGATE.test(exact));

  // One more x pushes the emoji past the cap: it is dropped whole.
  const over = replySubject("x".repeat(296) + "\u{1F389}");
  assert.equal(Array.from(over).length, 300);
  assert.ok(!LONE_SURROGATE.test(over));
  assert.ok(!over.includes("\u{1F389}"));

  const many = replySubject("\u{1F389}".repeat(400));
  assert.equal(Array.from(many).length, 300);
  assert.ok(!LONE_SURROGATE.test(many));

  // End to end: the draft subject decodes back to the same text with no replacement character.
  const { gmail, calls } = makeFake({ headers: [h("From", "p@x.test"), h("Subject", "x".repeat(295) + "\u{1F389}\u{1F389}")] });
  await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" });
  const decoded = decodeValue(sentRaw(calls).headers.get("subject")!);
  assert.ok(!decoded.includes("\uFFFD"));
  assert.equal(Array.from(decoded).length, 300);
});

test("References ids with a line breaker or NUL inside are dropped, valid ones stay", async () => {
  const { gmail, calls } = makeFake({
    headers: [
      h("From", "p@x.test"),
      h("Message-ID", "<me@x.test>"),
      h("References", "<r1@x.test> <r2\u2028@x.test> <r3\u0085@x.test> <r4\0@x.test> <r5\u2029@x.test> <r6@x.test>"),
    ],
  });
  await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" });
  const d = sentRaw(calls);
  assert.equal(d.headers.get("references"), "<r1@x.test> <r6@x.test> <me@x.test>");
  assert.ok(!/[\u2028\u2029\u0085\0]/.test(d.text));
});

// ---------- hostile headers stay fast ----------

test("1 MB headers: the draft is still built in well under a second", async () => {
  const big = (unit: string) => unit.repeat(Math.ceil(1_000_000 / unit.length));
  const { gmail, calls } = makeFake({
    headers: [
      h("From", "Pat <pat@x.test>"),
      h("Reply-To", big('"\\"')),
      h("Subject", big("re ") + "\u{1F389}"),
      h("Message-ID", "<" + "a".repeat(1_000_000) + ">"),
      h("References", big("<r@x.test> ") + "<last@x.test>"),
    ],
  });
  const t0 = performance.now();
  const out = await new GmailProvider(gmail).saveReplyDraft!("m1", { body: "b" });
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
  assert.equal(out.to, "pat@x.test", "a hostile Reply-To has no address; From is used");
  const d = sentRaw(calls);
  assert.equal(d.headers.has("in-reply-to"), false, "an oversized Message-ID is dropped");
  assert.equal(d.headers.has("references"), false, "and with it References");
  for (const line of d.rawLines) assert.ok(line.length <= 998, "RFC 5322 hard line limit");
  assert.equal(Array.from(decodeValue(d.headers.get("subject")!)).length, 300);

  const ok = makeFake({
    headers: [h("From", "p@x.test"), h("Message-ID", "<me@x.test>"), h("References", big("<r@x.test> ") + "<last@x.test>")],
  });
  const t1 = performance.now();
  await new GmailProvider(ok.gmail).saveReplyDraft!("m1", { body: "b" });
  assert.ok(performance.now() - t1 < 1000);
  const refs = sentRaw(ok.calls).headers.get("references")!.split(" ");
  assert.equal(refs.length, 10);
  assert.deepEqual(refs.slice(-2), ["<last@x.test>", "<me@x.test>"]);
});
