import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto, { randomUUID } from "node:crypto";
import * as accountRepo from "../repositories/accountRepo";
import * as connectionRepo from "../repositories/connectionRepo";
import * as identityRepo from "../repositories/identityRepo";
import * as labelConfigRepo from "../repositories/labelConfigRepo";
import * as msgRepo from "../repositories/processedMessageRepo";
import * as replyDraftRepo from "../repositories/replyDraftRepo";
import * as runJobRepo from "../repositories/runJobRepo";
import * as tagRepo from "../repositories/tagLibraryRepo";
import * as workspaceRepo from "../repositories/workspace";
import { createScratch, failInCiWithoutRls, rlsAvailable, rlsSkipReason, type Scratch } from "./helpers/rls";

// A sweep of every exported function of the nine repositories, run as workspace B with ids, emails and tokens that
// belong to workspace A, against a real Postgres with forced row-level security (the Hina host's setup).
// Each function must come back with nothing of A's (null, [], false, {count:0}, zeros, or an error), and A's rows must
// be exactly as they were afterwards. Needs SHIORI_RLS_ADMIN_URL (see rls.test.ts); skipped without it (failed when CI is set).
// The sweep proves row-level security plus the foreign-key-borrowing class; the application-level userId/accountId filters
// are covered by the existing standalone tests, which run with RLS off.
const skip = rlsAvailable() ? false : rlsSkipReason;
if (skip) console.log(`# repos.rls tests skipped: ${skip}`);
failInCiWithoutRls("repos.rls");

const WS_A = randomUUID();
const WS_B = randomUUID();

let s: Scratch;
const t = (name: string) => `"${s.schema}"."${name}"`;

interface Ids {
  workspaceId: string;
  accountId: string;
  identityId: string;
  email: string;
  rawToken: string;
  connA: string; // first connection
  connB: string; // second connection
  addressA: string;
  addressB: string;
  labelId: string;
  labelName: string;
  subject: string;
  draftId: string;
  runWait: string; // job keys of three runs on connA: waiting, active, completed
  runActive: string;
  runDone: string;
}
let A: Ids;
let B: Ids;

const sha256 = (raw: string) => crypto.createHash("sha256").update(raw).digest("hex");

// Seeded as the superuser (row-level security does not apply to it).
async function seed(workspaceId: string, name: string): Promise<Ids> {
  const q = (sql: string, params: unknown[]) => s.admin.query(sql, params);
  const ids: Ids = {
    workspaceId,
    accountId: randomUUID(),
    identityId: randomUUID(),
    email: `${name}-login@rls.test`,
    rawToken: crypto.randomBytes(16).toString("hex"),
    connA: randomUUID(),
    connB: randomUUID(),
    addressA: `${name}-one@rls.test`,
    addressB: `${name}-two@rls.test`,
    labelId: randomUUID(),
    labelName: `label-${name}`,
    subject: `subject of ${name}`,
    draftId: `draft-${name}`,
    runWait: `wait-${name}`,
    runActive: `active-${name}`,
    runDone: `done-${name}`,
  };
  await q(`insert into ${t("accounts")} (id, workspace_id, display_name) values ($1, $2, $3)`, [ids.accountId, workspaceId, name]);
  await q(
    `insert into ${t("login_identities")} (id, workspace_id, account_id, kind, subject, email, password_hash)
     values ($1, $2, $3, 'password', $4, $4, $5)`,
    [ids.identityId, workspaceId, ids.accountId, ids.email, `hash-${name}`],
  );
  await q(
    `insert into ${t("verification_tokens")} (id, workspace_id, identity_id, token_hash, pending_password_hash, expires_at)
     values ($1, $2, $3, $4, $5, now() + interval '1 day')`,
    [randomUUID(), workspaceId, ids.identityId, sha256(ids.rawToken), `pending-${name}`],
  );
  for (const [id, address] of [
    [ids.connA, ids.addressA],
    [ids.connB, ids.addressB],
  ]) {
    await q(
      `insert into ${t("connections")}
         (id, workspace_id, account_id, provider, address, provider_account_id, access_token, refresh_token,
          schedule_enabled, last_scheduled_run_at, last_manual_run_at, last_processed_at, last_processed_count)
       values ($1, $2, $3, 'gmail', $4, $4, $5, $6, true, now(), now(), now(), 5)`,
      [id, workspaceId, ids.accountId, address, `tok-a-${name}`, `tok-r-${name}`],
    );
  }
  const message = (conn: string, externalId: string, action: string, archived: boolean, important: boolean) =>
    q(
      `insert into ${t("processed_messages")}
         (id, workspace_id, connection_id, external_id, subject, category, action, is_archived, is_important, original_labels)
       values ($1, $2, $3, $4, $5, 'work', $6, $7, $8, '{}')`,
      [randomUUID(), workspaceId, conn, externalId, ids.subject, action, archived, important],
    );
  await message(ids.connA, "m1", "noise", false, false); // findUnarchivedNoise and markNoiseArchived would find it
  await message(ids.connA, "m2", "info", true, false); // setUnarchived would flip it
  await message(ids.connB, "m1", "info", false, true);
  await q(`insert into ${t("labels")} (id, workspace_id, account_id, name, tags, description) values ($1, $2, $3, $4, '{}', '')`, [
    ids.labelId,
    workspaceId,
    ids.accountId,
    ids.labelName,
  ]);
  await q(`insert into ${t("label_connections")} (workspace_id, label_id, connection_id, opted_out) values ($1, $2, $3, true)`, [
    workspaceId,
    ids.labelId,
    ids.connA,
  ]);
  await q(
    `insert into ${t("reply_drafts")} (id, workspace_id, connection_id, external_id, provider_draft_id, updated_at)
     values ($1, $2, $3, 'm1', $4, now())`,
    [randomUUID(), workspaceId, ids.connA, ids.draftId],
  );
  for (const [jobKey, state, stage] of [
    [ids.runWait, "waiting", null],
    [ids.runActive, "active", "classifying"],
    [ids.runDone, "completed", "done"],
  ] as const) {
    await q(
      `insert into ${t("run_jobs")} (id, workspace_id, connection_id, job_key, kind, state, payload, stage, fetched, processed, updated_at)
       values ($1, $2, $3, $4, 'free', $5::"${s.schema}"."RunState", '{}', $6, 7, 3, now() at time zone 'utc')`,
      [randomUUID(), workspaceId, ids.connA, jobKey, state, stage],
    );
  }
  return ids;
}

const TAG_KEYWORD = `sweep-${randomUUID()}`;
const DATA_TABLES = [
  "accounts",
  "login_identities",
  "verification_tokens",
  "connections",
  "processed_messages",
  "labels",
  "label_connections",
  "reply_drafts",
  "run_jobs",
];

// Every row of one workspace, as text, in a fixed order: equal before and after means the workspace was not touched.
async function snapshot(workspaceId: string): Promise<string> {
  const out: Record<string, unknown> = {};
  for (const table of DATA_TABLES) {
    const r = await s.admin.query<{ rows: unknown }>(
      `select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), '[]'::jsonb) as rows from ${t(table)} x where workspace_id = $1`,
      [workspaceId],
    );
    out[table] = r.rows[0].rows;
  }
  return JSON.stringify(out);
}

// Rows of ANY other workspace that point at one of A's owners: a write that borrowed A's id would leave one (a foreign key
// is checked without row-level security, so the database alone would let it through).
async function rowsPointingAtA(): Promise<Record<string, number>> {
  const conns = [A.connA, A.connB];
  const checks: [string, string, string[]][] = [
    ["processed_messages", "connection_id", conns],
    ["reply_drafts", "connection_id", conns],
    ["run_jobs", "connection_id", conns],
    ["label_connections", "connection_id", conns],
    ["label_connections", "label_id", [A.labelId]],
    ["labels", "account_id", [A.accountId]],
    ["connections", "account_id", [A.accountId]],
    ["login_identities", "account_id", [A.accountId]],
    ["verification_tokens", "identity_id", [A.identityId]],
  ];
  const out: Record<string, number> = {};
  for (const [table, column, ids] of checks) {
    const r = await s.admin.query<{ n: number }>(
      `select count(*)::int as n from ${t(table)} where workspace_id <> $1 and ${column} = any($2::uuid[])`,
      [WS_A, ids],
    );
    out[`${table}.${column}`] = r.rows[0].n;
  }
  return out;
}

// What the sweep can mistake for A's data coming back: ids and values only A's rows hold.
const idMarkers = () => [A.workspaceId, A.accountId, A.identityId, A.connA, A.connB, A.labelId];
const dataMarkers = () => [A.email, A.rawToken, sha256(A.rawToken), A.addressA, A.addressB, A.labelName, A.subject, A.draftId, A.runWait, A.runActive, A.runDone, "hash-alpha", "pending-alpha", "tok-a-alpha", "tok-r-alpha"];

// ---------- expectations ----------

type Outcome = (result: unknown) => void;
class Rejects {
  constructor(public match: (e: unknown) => boolean, public text: string) {}
}
type Expect = Outcome | Rejects;
type Case = [run: () => Promise<unknown>, expected: Expect];

const isNull: Outcome = (r) => assert.equal(r, null);
const isEmpty: Outcome = (r) => assert.deepEqual(r, []);
const isFalse: Outcome = (r) => assert.equal(r, false);
const isZero: Outcome = (r) => assert.deepEqual(r, { count: 0 });
const isUndefined: Outcome = (r) => assert.equal(r, undefined);
const isCountZero: Outcome = (r) => assert.equal(r, 0);
const throwsOwnerNotFound = new Rejects((e) => e instanceof workspaceRepo.OwnerNotFound, "OwnerNotFound");
const throwsNotFound = new Rejects((e) => (e as { code?: string })?.code === "P2025", "P2025 (record not found)");
const throwsRls = new Rejects((e) => /row-level security/.test((e as Error)?.message ?? ""), "row-level security error");
const throwsMessage = (m: RegExp) => new Rejects((e) => m.test((e as Error)?.message ?? ""), String(m));

interface Entry {
  repo: string;
  fn: string;
  cases: () => Case[];
  /** Not a database call: nothing to leak, listed so the table stays complete. */
  pure?: boolean;
  /** tagLibraryRepo only: the tables are shared on purpose, so the generic "nothing of A" scan does not apply. */
  shared?: boolean;
}

const draft = { providerDraftId: "evil-draft", openUrl: null };
const filters = { page: 1, limit: 20, isImportant: false, isArchived: false };
const tokens = (address: string) => ({ address, providerAccountId: address, accessToken: "a", refreshToken: "r" });

const emptyStats = {
  totalProcessed: 0,
  processedToday: 0,
  lastProcessedAt: null,
  lastRunAt: null,
  lastManualRunAt: null,
  lastActivityAt: null,
  lastActivityCount: 0,
};

const TABLE: Entry[] = [
  // ----- accountRepo -----
  {
    repo: "accountRepo",
    fn: "create",
    // Accounts get a random workspace from the database, which the policy refuses for B: nothing is created anywhere.
    cases: () => [[() => accountRepo.create({ displayName: "evil" }), throwsRls]],
  },
  {
    repo: "accountRepo",
    fn: "ensure",
    cases: () => [
      // A's account id under B's own workspace: the row is invisible to B, so the insert hits the primary key and the
      // answer is "this id belongs to someone else". Nothing of A is returned or overwritten.
      [() => accountRepo.ensure(A.accountId, WS_B), new Rejects((e) => e instanceof accountRepo.AccountWorkspaceMismatch, "AccountWorkspaceMismatch")],
      // A's id under A's workspace, asked by B: the policy refuses the write outright.
      [() => accountRepo.ensure(A.accountId, WS_A), throwsRls],
    ],
  },
  {
    repo: "accountRepo",
    fn: "AccountWorkspaceMismatch",
    pure: true,
    cases: () => [[async () => new accountRepo.AccountWorkspaceMismatch().message, (r) => assert.equal(r, "account belongs to another workspace")]],
  },
  { repo: "accountRepo", fn: "findById", cases: () => [[() => accountRepo.findById(A.accountId), isNull]] },
  { repo: "accountRepo", fn: "remove", cases: () => [[() => accountRepo.remove(A.accountId), isUndefined]] },

  // ----- identityRepo -----
  { repo: "identityRepo", fn: "findByKindSubject", cases: () => [[() => identityRepo.findByKindSubject("password", A.email), isNull]] },
  {
    repo: "identityRepo",
    fn: "findPasswordByEmail",
    cases: () => [
      [() => identityRepo.findPasswordByEmail(A.email), isNull],
      [() => identityRepo.findPasswordByEmail(`  ${A.email.toUpperCase()} `), isNull],
    ],
  },
  { repo: "identityRepo", fn: "createPassword", cases: () => [[() => identityRepo.createPassword(A.accountId, "evil@rls.test", "h"), throwsOwnerNotFound]] },
  { repo: "identityRepo", fn: "createGoogle", cases: () => [[() => identityRepo.createGoogle(A.accountId, "sub-evil", "evil@rls.test"), throwsOwnerNotFound]] },
  { repo: "identityRepo", fn: "createHina", cases: () => [[() => identityRepo.createHina(A.accountId, "hina-evil"), throwsOwnerNotFound]] },
  { repo: "identityRepo", fn: "removeHina", cases: () => [[() => identityRepo.removeHina(A.accountId), (r) => assert.equal(r, 0)]] },
  { repo: "identityRepo", fn: "markVerified", cases: () => [[() => identityRepo.markVerified(A.identityId), isZero]] },
  {
    repo: "identityRepo",
    fn: "createVerificationToken",
    cases: () => [[() => identityRepo.createVerificationToken(A.identityId, "pending-evil"), throwsMessage(/identity not found/)]],
  },
  { repo: "identityRepo", fn: "consumeVerificationToken", cases: () => [[() => identityRepo.consumeVerificationToken(A.rawToken), isNull]] },
  { repo: "identityRepo", fn: "verifyWithToken", cases: () => [[() => identityRepo.verifyWithToken(A.rawToken), isFalse]] },
  { repo: "identityRepo", fn: "listPendingPasswordHashes", cases: () => [[() => identityRepo.listPendingPasswordHashes(A.identityId), isEmpty]] },
  { repo: "identityRepo", fn: "listByAccount", cases: () => [[() => identityRepo.listByAccount(A.accountId), isEmpty]] },
  { repo: "identityRepo", fn: "rekeyGoogleSubject", cases: () => [[() => identityRepo.rekeyGoogleSubject(A.identityId, "sub-evil", "evil@rls.test"), throwsNotFound]] },
  { repo: "identityRepo", fn: "setEmail", cases: () => [[() => identityRepo.setEmail(A.identityId, "evil@rls.test"), throwsNotFound]] },
  {
    repo: "identityRepo",
    fn: "isUniqueViolation",
    pure: true,
    cases: () => [
      [async () => identityRepo.isUniqueViolation({ code: "P2002" }), (r) => assert.equal(r, true)],
      [async () => identityRepo.isUniqueViolation(new Error("boom")), isFalse],
    ],
  },

  // ----- labelConfigRepo -----
  {
    repo: "labelConfigRepo",
    fn: "getAllLabels",
    cases: () => [
      [() => labelConfigRepo.getAllLabels(A.accountId), isEmpty],
      // B's own account lists B's own label only
      [() => labelConfigRepo.getAllLabels(B.accountId), (r) => assert.deepEqual((r as { id: string }[]).map((l) => l.id), [B.labelId])],
    ],
  },
  {
    repo: "labelConfigRepo",
    fn: "getLabelsForConnection",
    cases: () => [
      [() => labelConfigRepo.getLabelsForConnection(A.accountId, A.connA), isEmpty],
      [() => labelConfigRepo.getLabelsForConnection(B.accountId, A.connA), isEmpty],
    ],
  },
  {
    repo: "labelConfigRepo",
    fn: "setOptOut",
    cases: () => [
      [() => labelConfigRepo.setOptOut(A.accountId, A.labelId, A.connA, false), isFalse],
      [() => labelConfigRepo.setOptOut(A.accountId, A.labelId, A.connB, true), isFalse],
      // B's own account with A's label and connection
      [() => labelConfigRepo.setOptOut(B.accountId, A.labelId, A.connA, false), isFalse],
    ],
  },
  {
    repo: "labelConfigRepo",
    fn: "findOwnedLabel",
    cases: () => [
      [() => labelConfigRepo.findOwnedLabel(A.accountId, A.labelId), isNull],
      [() => labelConfigRepo.findOwnedLabel(B.accountId, A.labelId), isNull],
    ],
  },
  { repo: "labelConfigRepo", fn: "createLabel", cases: () => [[() => labelConfigRepo.createLabel(A.accountId, "evil", ["x"], "d"), throwsOwnerNotFound]] },
  {
    repo: "labelConfigRepo",
    fn: "updateLabel",
    cases: () => [
      [() => labelConfigRepo.updateLabel(A.accountId, A.labelId, "renamed", ["x"], "d"), isNull],
      [() => labelConfigRepo.updateLabel(B.accountId, A.labelId, "renamed", ["x"], "d"), isNull],
    ],
  },
  {
    repo: "labelConfigRepo",
    fn: "deleteLabel",
    cases: () => [
      [() => labelConfigRepo.deleteLabel(A.accountId, A.labelId) as Promise<unknown>, isZero],
      [() => labelConfigRepo.deleteLabel(B.accountId, A.labelId) as Promise<unknown>, isZero],
    ],
  },

  // ----- processedMessageRepo -----
  { repo: "processedMessageRepo", fn: "isProcessed", cases: () => [[() => msgRepo.isProcessed(A.connA, "m1"), isFalse]] },
  {
    repo: "processedMessageRepo",
    fn: "markAsProcessed",
    cases: () => [
      [
        () => msgRepo.markAsProcessed(A.connA, "m1", { category: "c", type: "primary", action: "info", confidence: 1, subject: "evil", from: "evil", snippet: "evil" }),
        throwsOwnerNotFound,
      ],
    ],
  },
  { repo: "processedMessageRepo", fn: "getStats", cases: () => [[() => msgRepo.getStats([A.connA, A.connB]), (r) => assert.deepEqual(r, emptyStats)]] },
  {
    repo: "processedMessageRepo",
    fn: "getDashboard",
    cases: () => [[() => msgRepo.getDashboard([A.connA, A.connB]), (r) => assert.deepEqual(r, { totalProcessed: 0, processedToday: 0, labels: [], activeLabels: 0 })]],
  },
  {
    repo: "processedMessageRepo",
    fn: "list",
    cases: () => [
      [() => msgRepo.list([A.connA, A.connB], filters), (r) => assert.deepEqual(r, { emails: [], total: 0 })],
      [() => msgRepo.list([A.connA], { ...filters, label: "work", isArchived: true, isImportant: true }), (r) => assert.deepEqual(r, { emails: [], total: 0 })],
      [() => msgRepo.list([A.connA, A.connB], { ...filters, text: A.subject }), (r) => assert.deepEqual(r, { emails: [], total: 0 })],
      // Mixed: B's own connection next to A's. Only B's message comes back.
      [
        () => msgRepo.list([B.connA, A.connA, A.connB], filters),
        (r) => {
          const { emails, total } = r as { emails: { connectionId: string }[]; total: number };
          assert.equal(total, 2); // B's connection holds two messages (m1, m2)
          assert.ok(emails.every((e) => e.connectionId === B.connA));
        },
      ],
    ],
  },
  { repo: "processedMessageRepo", fn: "count", cases: () => [[() => msgRepo.count([A.connA, A.connB]), isCountZero]] },
  { repo: "processedMessageRepo", fn: "findByMessage", cases: () => [[() => msgRepo.findByMessage(A.connA, "m1"), isNull]] },
  { repo: "processedMessageRepo", fn: "setAction", cases: () => [[() => msgRepo.setAction(A.connA, "m1", "needs_action") as Promise<unknown>, isZero]] },
  { repo: "processedMessageRepo", fn: "setCategory", cases: () => [[() => msgRepo.setCategory(A.connA, "m1", "evil") as Promise<unknown>, isZero]] },
  { repo: "processedMessageRepo", fn: "setImportant", cases: () => [[() => msgRepo.setImportant(A.connA, "m1", true) as Promise<unknown>, isZero]] },
  { repo: "processedMessageRepo", fn: "setUnarchived", cases: () => [[() => msgRepo.setUnarchived(A.connA, "m2") as Promise<unknown>, isZero]] },
  { repo: "processedMessageRepo", fn: "saveArchived", cases: () => [[() => msgRepo.saveArchived(A.connA, "m9", ["INBOX"]), throwsOwnerNotFound]] },
  {
    repo: "processedMessageRepo",
    fn: "countFlags",
    // A has one archived message and one starred one on these connections; B counts none of them.
    cases: () => [[() => msgRepo.countFlags([A.connA, A.connB]), (r) => assert.deepEqual(r, { needsAction: 0, archived: 0, important: 0 })]],
  },
  {
    repo: "processedMessageRepo",
    fn: "seedIfMissing",
    cases: () => [
      // A's connection is not visible to B: nothing is created, nothing of A's is touched.
      [
        () => msgRepo.seedIfMissing(A.connA, "m1", { subject: "evil", from: "evil", snippet: "evil", category: "evil", type: "primary", action: "noise" }),
        throwsOwnerNotFound,
      ],
      [
        () => msgRepo.seedIfMissing(A.connA, "fresh", { subject: "evil", from: "evil", snippet: "evil", category: "evil", type: "primary", action: "noise" }),
        throwsOwnerNotFound,
      ],
    ],
  },
  { repo: "processedMessageRepo", fn: "findUnarchivedNoise", cases: () => [[() => msgRepo.findUnarchivedNoise([A.connA, A.connB]), isEmpty]] },
  { repo: "processedMessageRepo", fn: "markNoiseArchived", cases: () => [[() => msgRepo.markNoiseArchived([A.connA, A.connB]) as Promise<unknown>, isZero]] },

  // ----- replyDraftRepo -----
  { repo: "replyDraftRepo", fn: "find", cases: () => [[() => replyDraftRepo.find(A.connA, "m1"), isNull]] },
  {
    repo: "replyDraftRepo",
    fn: "save",
    cases: () => [
      // A's workspace id on A's connection, and B's own workspace id on A's connection (a foreign key is checked without
      // row-level security, so the database alone would let a row of B point at A's connection): all refused.
      [() => replyDraftRepo.save(A.workspaceId, A.connA, "m1", draft), throwsOwnerNotFound],
      [() => replyDraftRepo.save(A.workspaceId, A.connA, "fresh", draft), throwsOwnerNotFound],
      [() => replyDraftRepo.save(B.workspaceId, A.connA, "m1", draft), throwsOwnerNotFound],
      [() => replyDraftRepo.save(B.workspaceId, A.connA, "fresh", draft), throwsOwnerNotFound],
      // B's own connection still saves (and updates on a repeat)
      [() => replyDraftRepo.save(B.workspaceId, B.connA, "own", draft), (r) => assert.equal((r as { workspaceId: string }).workspaceId, B.workspaceId)],
      [() => replyDraftRepo.save(B.workspaceId, B.connA, "own", { providerDraftId: "again", openUrl: null }), (r) => assert.equal((r as { providerDraftId: string }).providerDraftId, "again")],
    ],
  },

  {
    repo: "replyDraftRepo",
    fn: "remove",
    cases: () => [
      // A's row, by its message and by its draft id: nothing is deleted (the row stays, which the snapshot proves).
      [() => replyDraftRepo.remove(A.connA, "m1", A.draftId) as Promise<unknown>, isZero],
      [() => replyDraftRepo.remove(A.connA, "m1", "any-draft") as Promise<unknown>, isZero],
    ],
  },

  // ----- runJobRepo -----
  {
    repo: "runJobRepo",
    fn: "create",
    cases: () => [
      // A run on A's connection, with A's workspace id or B's own: refused (the foreign key is checked without row-level security).
      [() => runJobRepo.create(A.connA, A.workspaceId, { jobKey: "evil-1", kind: "free", payload: {} }), throwsOwnerNotFound],
      [() => runJobRepo.create(A.connA, B.workspaceId, { jobKey: "evil-2", kind: "free", payload: {} }), throwsOwnerNotFound],
      [() => runJobRepo.create(A.connA, A.workspaceId, { jobKey: A.runWait, kind: "free", payload: {} }), throwsOwnerNotFound],
      // B's own connection still takes runs, and a repeat of the key is the same run.
      [() => runJobRepo.create(B.connA, B.workspaceId, { jobKey: "own-run", kind: "free", payload: {} }), (r) => assert.equal((r as { created: boolean }).created, true)],
      [() => runJobRepo.create(B.connA, B.workspaceId, { jobKey: "own-run", kind: "free", payload: {} }), (r) => assert.equal((r as { created: boolean }).created, false)],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "claim",
    cases: () => [
      [() => runJobRepo.claim(A.runWait, A.workspaceId), isNull],
      [() => runJobRepo.claim(A.runActive, A.workspaceId), isNull],
      [() => runJobRepo.claim(A.runDone, A.workspaceId), isNull],
      // Naming B's own workspace does not help either: the row is A's.
      [() => runJobRepo.claim(A.runWait, B.workspaceId), isNull],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "requeueStale",
    cases: () => [
      [() => runJobRepo.requeueStale(A.runActive, A.workspaceId, new Date(Date.now() + 3_600_000)), isFalse],
      [() => runJobRepo.requeueStale(A.runActive, B.workspaceId, new Date(Date.now() + 3_600_000)), isFalse],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "failStale",
    cases: () => [
      [() => runJobRepo.failStale(A.runActive, A.workspaceId, new Date(Date.now() + 3_600_000), "evil"), isFalse],
      [() => runJobRepo.failStale(A.runActive, B.workspaceId, new Date(Date.now() + 3_600_000), "evil"), isFalse],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "staleWaiting",
    cases: () => [
      [
        () => runJobRepo.staleWaiting(new Date(Date.now() + 3_600_000)),
        (r) => {
          const rows = r as { workspaceId: string }[];
          assert.ok(rows.length >= 1, "B's own waiting run is stale");
          assert.ok(rows.every((x) => x.workspaceId === B.workspaceId));
        },
      ],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "touchWaiting",
    cases: () => [
      [() => runJobRepo.touchWaiting(A.runWait, A.workspaceId, new Date(Date.now() + 3_600_000)), isFalse],
      [() => runJobRepo.touchWaiting(A.runWait, B.workspaceId, new Date(Date.now() + 3_600_000)), isFalse],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "progress",
    cases: () => [
      [() => runJobRepo.progress(A.connA, { stage: "evil", fetched: 99, processed: 99 }), isUndefined],
      [() => runJobRepo.progress(A.connB, { stage: "evil" }), isUndefined],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "finish",
    cases: () => [
      [() => runJobRepo.finish(A.runActive, "failed", "evil"), isUndefined],
      [() => runJobRepo.finish(A.runActive, "completed"), isUndefined],
    ],
  },
  { repo: "runJobRepo", fn: "requeue", cases: () => [[() => runJobRepo.requeue(A.runActive), isUndefined]] },
  {
    repo: "runJobRepo",
    fn: "find",
    cases: () => [
      [() => runJobRepo.find(A.runWait), isNull],
      [() => runJobRepo.find(A.runActive), isNull],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "listByStates",
    cases: () => [
      [() => runJobRepo.listByStates(["waiting", "active", "completed", "failed"], [A.connA, A.connB]), isEmpty],
      // Without a connection filter: only B's own runs (the seed gives B three on its first connection).
      [
        () => runJobRepo.listByStates(["waiting", "active", "completed", "failed"]),
        (r) => {
          const rows = r as { workspaceId: string; connectionId: string }[];
          assert.ok(rows.length >= 3);
          assert.ok(rows.every((x) => x.workspaceId === B.workspaceId && x.connectionId === B.connA));
        },
      ],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "removeWaiting",
    cases: () => [
      [() => runJobRepo.removeWaiting(A.runWait), isFalse],
      [() => runJobRepo.removeWaiting(A.runActive), isFalse],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "staleActive",
    cases: () => [
      [
        () => runJobRepo.staleActive(new Date(Date.now() + 3_600_000)),
        (r) => {
          const rows = r as { workspaceId: string }[];
          assert.ok(rows.length >= 1, "B's own active run is stale");
          assert.ok(rows.every((x) => x.workspaceId === B.workspaceId));
        },
      ],
    ],
  },
  {
    repo: "runJobRepo",
    fn: "prune",
    cases: () => [
      [() => runJobRepo.prune(A.connA, 0), isCountZero],
      [() => runJobRepo.prune(A.connA), isCountZero],
    ],
  },

  // ----- connectionRepo -----
  {
    repo: "connectionRepo",
    fn: "listByAccount",
    cases: () => [
      [() => connectionRepo.listByAccount(A.accountId), isEmpty],
      [() => connectionRepo.listByAccount(B.accountId), (r) => assert.deepEqual((r as { id: string }[]).map((c) => c.id).sort(), [B.connA, B.connB].sort())],
    ],
  },
  {
    repo: "connectionRepo",
    fn: "findOwned",
    cases: () => [
      [() => connectionRepo.findOwned(A.accountId, A.connA), isNull],
      [() => connectionRepo.findOwned(B.accountId, A.connA), isNull],
    ],
  },
  { repo: "connectionRepo", fn: "findById", cases: () => [[() => connectionRepo.findById(A.connA), isNull]] },
  {
    repo: "connectionRepo",
    fn: "findByProviderAccount",
    cases: () => [
      [() => connectionRepo.findByProviderAccount("gmail", A.addressA), isNull],
      [() => connectionRepo.findByProviderAccount("gmail", ` ${A.addressA.toUpperCase()} `), isNull],
    ],
  },
  {
    repo: "connectionRepo",
    fn: "createGmail",
    cases: () => [
      // A's mailbox for A's account, then a fresh mailbox for A's account: B cannot attach anything to A's account.
      [() => connectionRepo.createGmail(A.accountId, tokens(A.addressA)), throwsOwnerNotFound],
      [() => connectionRepo.createGmail(A.accountId, tokens(`fresh-${randomUUID()}@rls.test`)), throwsOwnerNotFound],
    ],
  },
  {
    repo: "connectionRepo",
    fn: "ensureFixed",
    cases: () => [
      // A's account (and A's address on it): B cannot see the account, so nothing is read or created.
      [() => connectionRepo.ensureFixed(A.accountId, { ...tokens("conformance-probe@invalid"), providerAccountId: "probe:evil" }), throwsOwnerNotFound],
      [() => connectionRepo.ensureFixed(A.accountId, tokens(A.addressA)), throwsOwnerNotFound],
    ],
  },
  { repo: "connectionRepo", fn: "updateTokens", cases: () => [[() => connectionRepo.updateTokens(A.connA, "evil", "evil") as Promise<unknown>, throwsNotFound]] },
  { repo: "connectionRepo", fn: "markNeedsReconnect", cases: () => [[() => connectionRepo.markNeedsReconnect(A.connA) as Promise<unknown>, isZero]] },
  { repo: "connectionRepo", fn: "markActive", cases: () => [[() => connectionRepo.markActive(A.connA) as Promise<unknown>, isZero]] },
  {
    repo: "connectionRepo",
    fn: "remove",
    cases: () => [
      [() => connectionRepo.remove(A.accountId, A.connA), isFalse],
      [() => connectionRepo.remove(B.accountId, A.connA), isFalse],
    ],
  },
  { repo: "connectionRepo", fn: "setCurrentJobId", cases: () => [[() => connectionRepo.setCurrentJobId(A.connA, "job-evil") as Promise<unknown>, isZero]] },
  {
    repo: "connectionRepo",
    fn: "toScheduleView",
    pure: true,
    cases: () => [
      [
        async () => connectionRepo.toScheduleView({ scheduleEnabled: true, scheduleType: "interval", intervalMinutes: 5 } as connectionRepo.Connection),
        (r) => assert.equal((r as { enabled: boolean }).enabled, true),
      ],
    ],
  },
  {
    repo: "connectionRepo",
    fn: "isIntBetween",
    pure: true,
    cases: () => [
      [async () => connectionRepo.isIntBetween(5, 1, 10), (r) => assert.equal(r, true)],
      [async () => connectionRepo.isIntBetween(11, 1, 10), isFalse],
    ],
  },
  {
    repo: "connectionRepo",
    fn: "DAILY_TIME_RE",
    pure: true,
    cases: () => [[async () => connectionRepo.DAILY_TIME_RE.test("09:30"), (r) => assert.equal(r, true)]],
  },
  {
    repo: "connectionRepo",
    fn: "scheduleUpdateData",
    pure: true,
    cases: () => [[async () => connectionRepo.scheduleUpdateData({ enabled: false, intervalMinutes: 0 }), (r) => assert.deepEqual(r, { scheduleEnabled: false })]],
  },
  {
    repo: "connectionRepo",
    fn: "updateSchedule",
    cases: () => [[() => connectionRepo.updateSchedule(A.connA, { enabled: false }) as Promise<unknown>, throwsNotFound]],
  },
  {
    repo: "connectionRepo",
    fn: "listScheduled",
    // A scheduler tick for B: both of A's connections have the schedule on, B's are the only ones it may see.
    cases: () => [[() => connectionRepo.listScheduled(), (r) => assert.deepEqual((r as { id: string }[]).map((c) => c.id).sort(), [B.connA, B.connB].sort())]],
  },
  {
    repo: "connectionRepo",
    fn: "claimCronRun",
    cases: () => [
      [() => connectionRepo.claimCronRun(A.connA), isFalse],
      // B's own connection is claimable, once: the claim itself works under row-level security.
      [() => connectionRepo.claimCronRun(B.connB), (r) => assert.equal(r, true)],
      [() => connectionRepo.claimCronRun(B.connB), isFalse],
      [() => connectionRepo.resetRunLock(B.connB) as Promise<unknown>, (r) => assert.deepEqual(r, { count: 1 })],
    ],
  },
  { repo: "connectionRepo", fn: "resetRunLock", cases: () => [[() => connectionRepo.resetRunLock(A.connA) as Promise<unknown>, isZero]] },
  {
    repo: "connectionRepo",
    fn: "touchScheduledRun",
    cases: () => [[() => connectionRepo.touchScheduledRun(A.connA, new Date()) as Promise<unknown>, isZero]],
  },
  { repo: "connectionRepo", fn: "recordProcessed", cases: () => [[() => connectionRepo.recordProcessed(A.connA, 99) as Promise<unknown>, isZero]] },
  {
    repo: "connectionRepo",
    fn: "finishRun",
    cases: () => [
      [() => connectionRepo.finishRun(A.connA, true) as Promise<unknown>, isZero],
      [() => connectionRepo.finishRun(A.connA, false) as Promise<unknown>, isZero],
    ],
  },
  {
    repo: "connectionRepo",
    fn: "AlreadyConnected",
    pure: true,
    cases: () => [[async () => new connectionRepo.AlreadyConnected().name, (r) => assert.equal(r, "AlreadyConnected")]],
  },

  // ----- workspace -----
  {
    repo: "workspace",
    fn: "OwnerNotFound",
    pure: true,
    cases: () => [[async () => new workspaceRepo.OwnerNotFound("account").message, (r) => assert.equal(r, "account not found")]],
  },
  { repo: "workspace", fn: "workspaceOfAccount", cases: () => [[() => workspaceRepo.workspaceOfAccount(A.accountId), throwsOwnerNotFound]] },
  { repo: "workspace", fn: "workspaceOfConnection", cases: () => [[() => workspaceRepo.workspaceOfConnection(A.connA), throwsOwnerNotFound]] },
  {
    repo: "workspace",
    fn: "validIds",
    pure: true,
    cases: () => [[async () => workspaceRepo.validIds([A.connA, "not-a-uuid"]), (r) => assert.deepEqual(r, [A.connA])]],
  },

  // ----- tagLibraryRepo: the one documented exception. The catalog has no workspace and no policy, on purpose. -----
  {
    repo: "tagLibraryRepo",
    fn: "getTopTags",
    shared: true,
    cases: () => [[() => tagRepo.getTopTags(TAG_KEYWORD), (r) => assert.deepEqual(r, ["alpha-tag"])]],
  },
  {
    repo: "tagLibraryRepo",
    fn: "updateTagLibrary",
    shared: true,
    cases: () => [[() => tagRepo.updateTagLibrary(TAG_KEYWORD, ["alpha-tag"]) as Promise<unknown>, isUndefined]],
  },
];

const MODULES: Record<string, Record<string, unknown>> = {
  accountRepo,
  connectionRepo,
  identityRepo,
  labelConfigRepo,
  processedMessageRepo: msgRepo,
  replyDraftRepo,
  runJobRepo,
  tagLibraryRepo: tagRepo,
  workspace: workspaceRepo,
};

before(async () => {
  if (skip) return;
  s = await createScratch();
  A = await seed(WS_A, "alpha");
  B = await seed(WS_B, "beta");
  // The shared tag catalog: recorded once, by the superuser.
  const lib = randomUUID();
  await s.admin.query(`insert into ${t("tag_library")} (id, keyword, "updatedAt") values ($1, $2, now())`, [lib, TAG_KEYWORD]);
  await s.admin.query(`insert into ${t("tag_counts")} (id, "libraryId", tag) values ($1, $2, 'alpha-tag')`, [randomUUID(), lib]);
});
after(async () => {
  if (s) await s.dispose();
});

// Needs no database: runs everywhere, so a new export without a table entry fails locally too.
test("rls sweep: the table of functions covers every export", () => {
  const inTable = new Set(TABLE.map((e) => `${e.repo}.${e.fn}`));
  assert.equal(inTable.size, TABLE.length, "a function is listed twice");
  const exported = new Set<string>();
  for (const [repo, mod] of Object.entries(MODULES)) for (const name of Object.keys(mod)) exported.add(`${repo}.${name}`);
  const missing = [...exported].filter((n) => !inTable.has(n));
  const stale = [...inTable].filter((n) => !exported.has(n));
  assert.deepEqual(missing, [], `exports missing from the sweep table (add them to TABLE in repos.rls.test.ts): ${missing.join(", ")}`);
  assert.deepEqual(stale, [], `table entries that are no longer exported: ${stale.join(", ")}`);
  assert.deepEqual(
    Object.keys(MODULES).sort(),
    ["accountRepo", "connectionRepo", "identityRepo", "labelConfigRepo", "processedMessageRepo", "replyDraftRepo", "runJobRepo", "tagLibraryRepo", "workspace"],
    "the nine repository modules",
  );
});

test("rls sweep: the seed has data a leak could show (guards against an empty sweep)", { skip }, async () => {
  for (const table of DATA_TABLES) {
    const r = await s.admin.query<{ n: number }>(`select count(*)::int as n from ${t(table)} where workspace_id = $1`, [WS_A]);
    assert.ok(r.rows[0].n > 0, `workspace A has no rows in ${table}`);
  }
  // Workspace A sees its own rows through the same repos, so an empty answer for B really is row-level security.
  await s.as(WS_A, async () => {
    assert.equal((await accountRepo.findById(A.accountId))?.id, A.accountId);
    assert.equal((await accountRepo.ensure(A.accountId, WS_A)).workspaceId, WS_A);
    assert.equal((await connectionRepo.findById(A.connA))?.id, A.connA);
    assert.equal((await msgRepo.findByMessage(A.connA, "m1"))?.subject, A.subject);
    assert.equal((await identityRepo.findPasswordByEmail(A.email))?.id, A.identityId);
    assert.equal((await labelConfigRepo.findOwnedLabel(A.accountId, A.labelId))?.name, A.labelName);
    assert.equal((await replyDraftRepo.find(A.connA, "m1"))?.providerDraftId, A.draftId);
    assert.equal((await runJobRepo.find(A.runWait))?.connectionId, A.connA);
    assert.equal((await runJobRepo.claim(A.runWait, A.workspaceId))?.state, "active"); // A can claim its own waiting run (undone below)
    await runJobRepo.requeue(A.runWait);
    assert.equal((await connectionRepo.listScheduled()).length, 2);
    assert.equal((await msgRepo.findUnarchivedNoise([A.connA])).length, 1);
  });
});

for (const entry of TABLE) {
  test(`rls sweep: ${entry.repo}.${entry.fn} shows nothing of another workspace`, { skip }, async () => {
    const beforeA = await snapshot(WS_A);
    const pointingBefore = await rowsPointingAtA();
    for (const [run, expected] of entry.cases()) {
      let settled: { ok: true; value: unknown } | { ok: false; error: unknown };
      try {
        settled = { ok: true, value: await s.as(WS_B, run) };
      } catch (error) {
        settled = { ok: false, error };
      }
      if (expected instanceof Rejects) {
        assert.ok(!settled.ok, `expected a rejection (${expected.text}) but it returned ${settled.ok ? JSON.stringify(settled.value) : ""}`);
        assert.ok(expected.match(settled.error), `expected ${expected.text}, got ${String((settled.error as Error)?.message ?? settled.error)}`);
        // An error must not carry A's data either (the ids passed in are the caller's own).
        if (!entry.shared) {
          const text = String((settled.error as Error)?.message ?? settled.error);
          for (const marker of dataMarkers()) assert.ok(!text.includes(marker), `the error text contains A's ${marker}`);
        }
      } else {
        if (!settled.ok) throw settled.error;
        expected(settled.value);
        if (!entry.shared && !entry.pure) {
          const text = JSON.stringify(settled.value) ?? "";
          for (const marker of [...idMarkers(), ...dataMarkers()]) assert.ok(!text.includes(marker), `the result contains A's ${marker}`);
        }
      }
    }
    // Writes included: A's rows are exactly as before, and nothing in another workspace points at A's rows.
    assert.equal(await snapshot(WS_A), beforeA, "workspace A's rows changed");
    const pointing = await rowsPointingAtA();
    assert.deepEqual(pointing, pointingBefore, `a row of another workspace now points at A's owners: ${JSON.stringify(pointing)}`);
  });
}

// The key is unique per workspace, not across them: two workspaces may hold a run with the same key, each sees only its own.
test("rls sweep: the same job key in two workspaces is two runs", { skip }, async () => {
  const key = `shared-${randomUUID()}`;
  const mk = (ws: string, conn: string) => s.as(ws, () => runJobRepo.create(conn, ws, { jobKey: key, kind: "free", payload: {} }));
  const [a, b] = [await mk(WS_A, A.connA), await mk(WS_B, B.connA)];
  assert.ok(a.created && b.created);
  assert.notEqual(a.row.id, b.row.id);
  assert.equal((await s.as(WS_A, () => runJobRepo.find(key)))?.id, a.row.id);
  assert.equal((await s.as(WS_B, () => runJobRepo.find(key)))?.id, b.row.id);
  // B claims its own run; A's stays waiting.
  assert.equal((await s.as(WS_B, () => runJobRepo.claim(key, WS_B)))?.id, b.row.id);
  assert.equal((await s.as(WS_A, () => runJobRepo.find(key)))?.state, "waiting");
  await s.admin.query(`delete from ${t("run_jobs")} where job_key = $1`, [key]);
});

test("rls sweep: the shared tag catalog is the one exception, and it is shared both ways", { skip }, async () => {
  const keyword = `exception-${randomUUID()}`;
  // B records, A reads it: no workspace on the catalog (documented in the module guide and the host's shared-table list).
  await s.as(WS_B, () => tagRepo.updateTagLibrary(keyword, ["from-b"]));
  assert.deepEqual(await s.as(WS_A, () => tagRepo.getTopTags(keyword)), ["from-b"]);
  const rls = await s.admin.query<{ relname: string; rowsecurity: boolean }>(
    `select c.relname, c.relrowsecurity as rowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relname in ('tag_library', 'tag_counts')`,
    [s.schema],
  );
  assert.equal(rls.rows.length, 2);
  assert.ok(rls.rows.every((r) => r.rowsecurity === false), "the shared tables carry no row-level security");
  // Every other table of the schema is locked down (so the shared pair is the only exception).
  const locked = await s.admin.query<{ relname: string }>(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relkind = 'r' and not c.relrowsecurity and c.relname not like '\\_%'`,
    [s.schema],
  );
  assert.deepEqual(locked.rows.map((r) => r.relname).sort(), ["tag_counts", "tag_library"]);
});
