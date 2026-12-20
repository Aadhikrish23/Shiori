import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import assert from "node:assert/strict";
import { prisma } from "../../db/prisma";
import * as accountRepo from "../../repositories/accountRepo";
import * as connectionRepo from "../../repositories/connectionRepo";
import { encrypt } from "../../utils/crypto";
import { setMailTransport } from "../../services/mailer";
import { registerWithPassword, verifyEmail } from "../../services/authService";
import type { EmailQueue, QueueJob } from "../../queue/emailQueue";
import { MessageNotFound, ReconnectRequired } from "../../services/providers";
import type { MailProvider, ProviderMessage, SavedReplyDraft } from "../../services/providers";
import { extractAddress } from "../../utils/replyText";

// Shared by the job, scheduler, socket and job-route tests. Everything is created under accounts that
// the test deletes afterwards (cascade removes connections, labels and messages).

export const PASSWORD = "correct horse battery";

export const newRun = (prefix: string) => `${prefix}${Date.now()}`;

export const cleanupAccounts = async (accountIds: string[]) => {
  if (accountIds.length) await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
};

export const makeAccount = async (plan: "free" | "premium" = "free") => {
  const account = await accountRepo.create({ displayName: "test" });
  if (plan === "premium") await prisma.account.update({ where: { id: account.id }, data: { plan } });
  return account;
};

export const makeConnection = (accountId: string, address: string) =>
  connectionRepo.createGmail(accountId, {
    address,
    providerAccountId: address,
    accessToken: encrypt("access"),
    refreshToken: encrypt("refresh"),
  });

export const makeLabel = async (
  accountId: string,
  name: string,
  tags: string[] = ["x"],
  description = "",
) => {
  const { workspaceId } = (await accountRepo.findById(accountId))!;
  return prisma.label.create({ data: { workspaceId, accountId, name, tags, description } });
};

// ---------- in-memory queue ----------

export type FakeJob = QueueJob & {
  name: string;
  opts: any;
  state: string;
  progress: unknown;
};

export class FakeQueue implements EmailQueue {
  jobs: FakeJob[] = [];
  failNext = false;
  private seq = 0;

  async add(name: string, data: any, opts: any = {}) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("queue down");
    }
    const job: FakeJob = {
      id: opts?.jobId ?? String(++this.seq),
      name,
      data: JSON.parse(JSON.stringify(data)), // what Redis would hand back
      opts,
      state: "waiting",
      progress: 0,
      getState: async () => job.state,
      remove: async () => {
        if (job.state === "active") throw new Error("Job is locked");
        this.jobs = this.jobs.filter((j) => j !== job);
      },
    };
    this.jobs.push(job);
    return { id: job.id };
  }
  async getJobs(types: string[]) {
    return this.jobs.filter((j) => types.includes(j.state));
  }
  async getJob(id: string) {
    return this.jobs.find((j) => j.id === id);
  }
}

// ---------- fake mailbox ----------

export class FakeProvider implements MailProvider {
  readonly provider = "gmail" as const;
  readonly capabilities = { canDraft: false };
  calls: string[] = [];
  constructor(
    private readonly batches: ProviderMessage[][],
    private readonly failWith?: Error,
  ) {}
  async *fetchMessages() {
    for (const b of this.batches) yield b;
    if (this.failWith) throw this.failWith;
  }
  async countMessages() {
    return 0;
  }
  async getMessage(externalId: string) {
    return { externalId, subject: "", from: "", body: "", snippet: "" };
  }
  async ensureLabel(name: string) {
    this.calls.push(`ensureLabel ${name}`);
    return `L:${name}`;
  }
  async applyLabel(id: string, labelId: string) {
    this.calls.push(`applyLabel ${id} ${labelId}`);
  }
  async removeLabel(id: string, labelId: string) {
    this.calls.push(`removeLabel ${id} ${labelId}`);
  }
  async archive(id: string) {
    this.calls.push(`archive ${id}`);
    return ["INBOX", "CATEGORY_UPDATES"];
  }
  async unarchive(id: string, labels: string[]) {
    this.calls.push(`unarchive ${id} ${labels.join(",")}`);
  }
  async star(id: string) {
    this.calls.push(`star ${id}`);
  }
  async unstar(id: string) {
    this.calls.push(`unstar ${id}`);
  }
}

// A mailbox that remembers every call (name and arguments, in order) and holds the messages it is given. Drafts live in
// `drafts` (id -> text); saving to an id that exists updates it. Unknown messages are MessageNotFound, like Gmail's 404.
export type MailboxMessage = { subject: string; from: string; body: string; snippet: string; replyTo?: string };

export class RecordingMailbox implements MailProvider {
  readonly provider = "gmail" as const;
  capabilities = { canDraft: true };
  calls: string[] = [];
  drafts = new Map<string, string>();
  private draftNo = 0;
  constructor(public messages: Record<string, MailboxMessage> = {}) {}

  private message(externalId: string): MailboxMessage {
    const m = this.messages[externalId];
    if (!m) throw new MessageNotFound();
    return m;
  }
  /** The calls that change the mailbox (everything but reads). */
  get writes(): string[] {
    return this.calls.filter((c) => !/^(getMessage|replyAddress|countMessages) /.test(c));
  }
  async *fetchMessages() {}
  async countMessages() {
    this.calls.push("countMessages -");
    return 0;
  }
  async getMessage(externalId: string) {
    this.calls.push(`getMessage ${externalId}`);
    const m = this.message(externalId);
    return { externalId, subject: m.subject, from: m.from, body: m.body, snippet: m.snippet };
  }
  async replyAddress(externalId: string) {
    this.calls.push(`replyAddress ${externalId}`);
    const m = this.message(externalId);
    return extractAddress(m.replyTo || "") ?? extractAddress(m.from);
  }
  async ensureLabel(name: string) {
    this.calls.push(`ensureLabel ${name}`);
    return `Label_${name.replace(/[^A-Za-z0-9]/g, "_")}`;
  }
  async applyLabel(id: string, labelId: string) {
    this.calls.push(`applyLabel ${id} ${labelId}`);
  }
  async removeLabel(id: string, labelId: string) {
    this.calls.push(`removeLabel ${id} ${labelId}`);
  }
  async archive(id: string) {
    this.calls.push(`archive ${id}`);
    return ["INBOX", "CATEGORY_UPDATES"];
  }
  async unarchive(id: string, labels: string[]) {
    this.calls.push(`unarchive ${id} ${labels.join(",")}`);
  }
  async star(id: string) {
    this.calls.push(`star ${id}`);
  }
  async unstar(id: string) {
    this.calls.push(`unstar ${id}`);
  }
  async saveReplyDraft(externalId: string, draft: { body: string }, existingDraftId?: string): Promise<SavedReplyDraft> {
    this.calls.push(`saveReplyDraft ${externalId}`);
    const m = this.message(externalId);
    const to = extractAddress(m.replyTo || "") ?? extractAddress(m.from) ?? "";
    if (existingDraftId && this.drafts.has(existingDraftId)) {
      this.drafts.set(existingDraftId, draft.body);
      return { draftId: existingDraftId, openUrl: null, to, updated: true };
    }
    const draftId = `d${++this.draftNo}`;
    this.drafts.set(draftId, draft.body);
    return { draftId, openUrl: `https://mail.google.com/mail/#drafts?compose=${draftId}`, to, updated: false };
  }
  async deleteReplyDraft(draftId: string) {
    this.calls.push(`deleteReplyDraft ${draftId}`);
    this.drafts.delete(draftId);
  }
}

export const msg = (externalId: string): ProviderMessage => ({
  externalId,
  subject: `subject ${externalId}`,
  sender: "someone@example.test",
  snippet: `snippet ${externalId}`,
});

export { ReconnectRequired };

// ---------- HTTP app with sign-in (for route and socket tests) ----------

let lastMailToken = "";
export const captureMail = () =>
  setMailTransport(async (_to, _subject, text) => {
    lastMailToken = text.match(/token=([0-9a-f]+)/)?.[1] ?? "";
  });

export class Client {
  cookie = "";
  constructor(private readonly base: () => string) {}
  async call(method: string, path: string, body?: unknown) {
    const res = await fetch(this.base() + path, {
      method,
      redirect: "manual",
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const [name, value] = pair.split("=");
      this.cookie = value === "" ? "" : `${name}=${value}`;
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not json */
    }
    return { status: res.status, json, text };
  }
  get = (p: string) => this.call("GET", p);
  post = (p: string, b: unknown = {}) => this.call("POST", p, b);
  put = (p: string, b: unknown = {}) => this.call("PUT", p, b);
  delete = (p: string) => this.call("DELETE", p);
}

export const listen = async (server: Server) => {
  server.listen(0);
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

// Registers, verifies and logs in a password account; returns its client, id and the session cookie.
export const signIn = async (base: () => string, email: string) => {
  await registerWithPassword({ email, password: PASSWORD });
  assert.equal(await verifyEmail(lastMailToken), true);
  const c = new Client(base);
  const login = await c.post("/api/auth/login", { email, password: PASSWORD });
  assert.equal(login.status, 200);
  return { c, accountId: login.json.user.id as string, cookie: c.cookie };
};
