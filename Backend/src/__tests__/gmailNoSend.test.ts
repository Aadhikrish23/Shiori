import { test } from "node:test";
import assert from "node:assert/strict";
import type { gmail_v1 } from "googleapis";
import { GmailProvider } from "../services/providers/gmailProvider";
import { SendAttempt, attempts, fakeGmail, guarded, type Seen } from "./helpers/guardedGmail";

// Nothing is ever sent. The gmail.modify scope alone does not prevent that (Google accepts it for
// messages.send and drafts.send too); what prevents it is that no send code exists. This test proves that for
// GmailProvider at run time: the fake client throws the moment any object, at any depth, has its `send`
// property read, then every provider method is run, including the draft create, update and 404-fallback paths.

test("the guard really trips: reading send, at any depth, throws and is recorded", () => {
  attempts.length = 0;
  const seen: Seen = [];
  const gmail = guarded(fakeGmail(), seen) as unknown as Record<string, any>;
  assert.throws(() => gmail.users.messages.send, SendAttempt);
  assert.throws(() => gmail.users.drafts.send, SendAttempt);
  assert.throws(() => gmail.users.send, SendAttempt);
  assert.throws(() => gmail.send, SendAttempt);
  assert.throws(() => "send" in gmail.users.drafts, SendAttempt);
  assert.doesNotThrow(() => gmail.users.drafts.create);
  assert.equal(attempts.length, 5, "every attempt was recorded before it threw");
  attempts.length = 0;
});

// The provider methods the run below exercises. A new method on GmailProvider that is in neither list fails
// the next test, so it cannot be added without being covered here (or being declared a private helper).
const EXERCISED = [
  "fetchMessages",
  "countMessages",
  "getMessage",
  "ensureLabel",
  "applyLabel",
  "archive",
  "unarchive",
  "star",
  "unstar",
  "saveReplyDraft",
  "removeLabel",
  "deleteReplyDraft",
  "replyAddress",
];
const PRIVATE_HELPERS = ["constructor", "guard", "openUrl", "modify"]; // reached only through the methods above

test("every GmailProvider method is covered by the no-send run", () => {
  const names = Object.getOwnPropertyNames(GmailProvider.prototype);
  const uncovered = names.filter((n) => !EXERCISED.includes(n) && !PRIVATE_HELPERS.includes(n));
  assert.deepEqual(uncovered, [], `add these methods to the no-send run and to EXERCISED: ${uncovered.join(", ")}`);
  for (const n of EXERCISED) assert.ok(names.includes(n), `${n} still exists on GmailProvider`);
});

test("no send at run time: every GmailProvider method runs against a client that throws on any `send`", async () => {
  attempts.length = 0;
  const seen: Seen = [];
  const gmail = guarded(fakeGmail(), seen) as unknown as gmail_v1.Gmail;
  const provider = new GmailProvider(gmail, undefined, "me@box.test");

  const batches = [];
  for await (const b of provider.fetchMessages({ start: new Date(0), end: new Date() })) batches.push(b);
  await provider.countMessages();
  await provider.getMessage("m1");
  await provider.ensureLabel("shiori");
  await provider.ensureLabel("other");
  await provider.applyLabel("m1", "L1");
  await provider.archive("m1");
  await provider.unarchive("m1", ["INBOX"]);
  await provider.star("m1");
  await provider.unstar("m1");
  await provider.removeLabel("m1", "L1");
  assert.equal(await provider.replyAddress!("m1"), "sender@x.test");
  const created = await provider.saveReplyDraft!("m1", { body: "Thanks!" });
  assert.equal(created.updated, false);
  const updated = await provider.saveReplyDraft!("m1", { body: "Thanks again" }, created.draftId);
  assert.equal(updated.updated, true);
  const recreated = await provider.saveReplyDraft!("m1", { body: "Third" }, "gone"); // update 404 -> create
  assert.equal(recreated.updated, false);
  await provider.deleteReplyDraft!(created.draftId);
  await provider.deleteReplyDraft!("gone"); // a draft that is already gone is not an error

  // The run really used the client (the proxy was not bypassed), and never touched anything called send.
  for (const used of [
    "gmail.users.messages.list",
    "gmail.users.messages.get",
    "gmail.users.messages.modify",
    "gmail.users.labels.list",
    "gmail.users.labels.create",
    "gmail.users.drafts.create",
    "gmail.users.drafts.update",
    "gmail.users.drafts.delete",
  ]) {
    assert.ok(seen.includes(used), `${used} was used`);
  }
  assert.ok(!seen.some((p) => /\.send$/i.test(p)), "no send property was read");
  assert.deepEqual(attempts, [], "no send attempt was made, even one that was caught");
});
