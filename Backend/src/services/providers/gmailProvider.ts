import type { gmail_v1 } from "googleapis";
import { extractAddress, replySubject } from "../../utils/replyText";
import { buildReplyMime, isValidMessageId } from "./gmailReplyMime";
import {
  MailProvider,
  MessageNotFound,
  NoReplyAddress,
  ProviderMessage,
  ReconnectRequired,
  SavedReplyDraft,
} from "./types";

// Labels removed when a message is archived (same set as the old archiveEmail).
const ARCHIVE_REMOVE_LABELS = ["INBOX", "CATEGORY_PERSONAL", "CATEGORY_UPDATES"];
const STREAM_PAGE_SIZE = 50;

const header = (headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string) =>
  headers?.find((h) => h.name === name)?.value || "";

// Header lookup for text that came from the sender: names match in any case, values lose CR/LF/NUL.
const incoming = (headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string) =>
  (headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || "")
    .replace(/[\r\n\0]+/g, " ")
    .trim();

// How much of a References header is read: far more than MAX_REFERENCES ids of any normal length.
const REFERENCES_SCAN_CHARS = 16_384;
const REPLY_HEADERS = ["From", "Reply-To", "Subject", "Message-ID", "References"];
const MAX_REFERENCES = 10;

// Where a reply goes: Reply-To when it holds a valid address, else From.
const replyRecipient = (headers: gmail_v1.Schema$MessagePartHeader[] | undefined): string | null =>
  extractAddress(incoming(headers, "Reply-To")) ?? extractAddress(incoming(headers, "From"));

function extractBody(payload: any): string {
  if (!payload) return "";

  const getBody = (part: any): string | null => {
    if (part.body?.data) {
      return Buffer.from(part.body.data, "base64url").toString("utf-8");
    }
    if (part.parts) {
      for (const p of part.parts) {
        const result = getBody(p);
        if (result) return result;
      }
    }
    return null;
  };

  return getBody(payload) || "";
}

// Google gives up on a grant with `invalid_grant`, answers `unauthorized_client` for a token issued to another Google
// app (the uploaded one was replaced), or answers 401 even after the client refreshed.
const LOST_GRANT = ["invalid_grant", "unauthorized_client"];

// HTTP status of a Google error, wherever the client library put it (number or string).
const statusOf = (err: any): number => Number(err?.code ?? err?.status ?? err?.response?.status);

const needsReconnect = (err: any): boolean => {
  if (err instanceof ReconnectRequired) return true;
  if (LOST_GRANT.includes(err?.response?.data?.error)) return true;
  if (typeof err?.message === "string" && LOST_GRANT.some((e) => err.message.includes(e))) return true;
  return statusOf(err) === 401;
};

export class GmailProvider implements MailProvider {
  readonly provider = "gmail" as const;
  readonly capabilities = { canDraft: true };

  constructor(
    private readonly gmail: gmail_v1.Gmail,
    private readonly onReconnectRequired: () => void | Promise<void> = () => {},
    // Only used to build the link that opens the draft in the right Gmail window.
    private readonly mailboxAddress = "",
  ) {}

  // Turns grant failures into ReconnectRequired (and tells the owner once); everything else passes through.
  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (needsReconnect(err)) {
        try {
          await this.onReconnectRequired();
        } catch {
          // A failing callback (e.g. DB outage) must never hide ReconnectRequired.
        }
        throw err instanceof ReconnectRequired ? err : new ReconnectRequired();
      }
      if (statusOf(err) === 404) throw new MessageNotFound();
      throw err;
    }
  }

  async *fetchMessages(range: { start: Date; end: Date }): AsyncGenerator<ProviderMessage[]> {
    const after = Math.floor(range.start.getTime() / 1000);
    const before = Math.floor(range.end.getTime() / 1000);

    let nextPageToken: string | undefined;

    do {
      const res = await this.guard(() =>
        this.gmail.users.messages.list({
          userId: "me",
          q: `after:${after} before:${before}`,
          maxResults: STREAM_PAGE_SIZE,
          pageToken: nextPageToken,
        }),
      );

      const messages = res.data.messages || [];

      const batch: ProviderMessage[] = await this.guard(() =>
        Promise.all(
          messages.map(async (msg) => {
            const full = await this.gmail.users.messages.get({ userId: "me", id: msg.id! });
            const headers = full.data.payload?.headers || [];
            return {
              externalId: msg.id!,
              subject: header(headers, "Subject"),
              sender: header(headers, "From"),
              snippet: full.data.snippet || "",
            };
          }),
        ),
      );

      yield batch;

      nextPageToken = res.data.nextPageToken || undefined;
    } while (nextPageToken);
  }

  countMessages(): Promise<number> {
    return this.guard(async () => {
      const res = await this.gmail.users.messages.list({ userId: "me" });
      return res.data.resultSizeEstimate || 0;
    });
  }

  getMessage(externalId: string) {
    return this.guard(async () => {
      const res = await this.gmail.users.messages.get({ userId: "me", id: externalId });
      const payload = res.data.payload;
      const headers = payload?.headers || [];
      return {
        externalId,
        subject: header(headers, "Subject"),
        from: header(headers, "From"),
        body: extractBody(payload),
        snippet: res.data.snippet || "",
      };
    });
  }

  ensureLabel(name: string): Promise<string | null> {
    return this.guard(async () => {
      const findByName = async () => {
        const res = await this.gmail.users.labels.list({ userId: "me" });
        return (res.data.labels || []).find((l) => l.name?.toLowerCase() === name.toLowerCase());
      };

      const found = await findByName();
      if (found) return found.id!;

      try {
        const created = await this.gmail.users.labels.create({
          userId: "me",
          requestBody: {
            name,
            labelListVisibility: "labelShow",
            messageListVisibility: "show",
          },
        });
        return created.data.id!;
      } catch (err: any) {
        // Race: someone created it between our list and create.
        if (statusOf(err) === 409) {
          return (await findByName())?.id || null;
        }
        throw err;
      }
    });
  }

  applyLabel(externalId: string, labelId: string): Promise<void> {
    return this.modify(externalId, { addLabelIds: [labelId] });
  }

  removeLabel(externalId: string, labelId: string): Promise<void> {
    return this.modify(externalId, { removeLabelIds: [labelId] });
  }

  archive(externalId: string): Promise<string[]> {
    return this.guard(async () => {
      const message = await this.gmail.users.messages.get({ userId: "me", id: externalId });
      const originalLabels = message.data.labelIds || [];
      await this.gmail.users.messages.modify({
        userId: "me",
        id: externalId,
        requestBody: { removeLabelIds: ARCHIVE_REMOVE_LABELS },
      });
      return originalLabels;
    });
  }

  unarchive(externalId: string, labelIds: string[]): Promise<void> {
    const toRestore = [...new Set(labelIds.length ? labelIds : ["INBOX"])];
    return this.modify(externalId, { addLabelIds: toRestore });
  }

  star(externalId: string): Promise<void> {
    return this.modify(externalId, { addLabelIds: ["STARRED"] });
  }

  unstar(externalId: string): Promise<void> {
    return this.modify(externalId, { removeLabelIds: ["STARRED"] });
  }

  // Saves `draft.body` as a text/plain reply draft in the original's thread. Never sends (R2): only
  // users.drafts.create / users.drafts.update are used, both covered by the gmail.modify scope.
  saveReplyDraft(
    externalId: string,
    draft: { body: string },
    existingDraftId?: string,
  ): Promise<SavedReplyDraft> {
    return this.guard(async () => {
      const original = await this.gmail.users.messages.get({
        userId: "me",
        id: externalId,
        format: "metadata",
        metadataHeaders: REPLY_HEADERS,
      });
      const headers = original.data.payload?.headers || [];

      const to = replyRecipient(headers);
      if (!to) throw new NoReplyAddress();

      const messageId = incoming(headers, "Message-ID");
      const inReplyTo = isValidMessageId(messageId) ? messageId : undefined;
      const references = [
        // Only the tail matters (the last ids are kept), so a huge header is cut before it is scanned.
        ...(incoming(headers, "References").slice(-REFERENCES_SCAN_CHARS).match(/<[^<>\s]{1,200}>/g) ?? []).filter(
          isValidMessageId,
        ),
        ...(inReplyTo ? [inReplyTo] : []),
      ].slice(-MAX_REFERENCES);

      const raw = Buffer.from(
        buildReplyMime({
          to,
          subject: replySubject(incoming(headers, "Subject")),
          body: draft.body,
          inReplyTo,
          references: inReplyTo ? references : [],
        }),
        "utf-8",
      ).toString("base64url");
      const message = { raw, threadId: original.data.threadId || undefined };

      let updated = false;
      let saved: gmail_v1.Schema$Draft | undefined;
      if (existingDraftId) {
        try {
          saved = (
            await this.gmail.users.drafts.update({
              userId: "me",
              id: existingDraftId,
              requestBody: { id: existingDraftId, message },
            })
          ).data;
          updated = true;
        } catch (err) {
          // The draft was sent or deleted in Gmail: make a new one instead.
          if (statusOf(err) !== 404) throw err;
        }
      }
      if (!saved) {
        saved = (await this.gmail.users.drafts.create({ userId: "me", requestBody: { message } })).data;
      }

      const draftId = saved.id;
      if (!draftId) throw new Error("Gmail returned no draft id");
      return { draftId, openUrl: this.openUrl(saved.message?.id), to, updated };
    });
  }

  // Deletes one draft with users.drafts.delete (covered by the gmail.modify scope). Never sends. Gone already is fine.
  deleteReplyDraft(draftId: string): Promise<void> {
    return this.guard(async () => {
      try {
        await this.gmail.users.drafts.delete({ userId: "me", id: draftId });
      } catch (err) {
        if (statusOf(err) !== 404) throw err;
      }
    });
  }

  // The address saveReplyDraft would write to, so a description can name it before anything is saved.
  replyAddress(externalId: string): Promise<string | null> {
    return this.guard(async () => {
      const original = await this.gmail.users.messages.get({
        userId: "me",
        id: externalId,
        format: "metadata",
        metadataHeaders: REPLY_HEADERS,
      });
      return replyRecipient(original.data.payload?.headers || []);
    });
  }

  private openUrl(draftMessageId: string | null | undefined): string | null {
    if (!draftMessageId) return null;
    const authuser = this.mailboxAddress ? `?authuser=${encodeURIComponent(this.mailboxAddress)}` : "";
    return `https://mail.google.com/mail/${authuser}#drafts?compose=${encodeURIComponent(draftMessageId)}`;
  }

  private modify(externalId: string, requestBody: gmail_v1.Schema$ModifyMessageRequest): Promise<void> {
    return this.guard(async () => {
      await this.gmail.users.messages.modify({ userId: "me", id: externalId, requestBody });
    });
  }
}
