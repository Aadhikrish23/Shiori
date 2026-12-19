import type { gmail_v1 } from "googleapis";
import { MailProvider, MessageNotFound, ProviderMessage, ReconnectRequired } from "./types";

// Labels removed when a message is archived (same set as the old archiveEmail).
const ARCHIVE_REMOVE_LABELS = ["INBOX", "CATEGORY_PERSONAL", "CATEGORY_UPDATES"];
const STREAM_PAGE_SIZE = 50;

const header = (headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string) =>
  headers?.find((h) => h.name === name)?.value || "";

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

// Google gives up on a grant with `invalid_grant`, or answers 401 even after the client refreshed.
// HTTP status of a Google error, wherever the client library put it (number or string).
const statusOf = (err: any): number => Number(err?.code ?? err?.status ?? err?.response?.status);

const needsReconnect = (err: any): boolean => {
  if (err instanceof ReconnectRequired) return true;
  if (err?.response?.data?.error === "invalid_grant") return true;
  if (typeof err?.message === "string" && err.message.includes("invalid_grant")) return true;
  return statusOf(err) === 401;
};

export class GmailProvider implements MailProvider {
  readonly provider = "gmail" as const;

  constructor(
    private readonly gmail: gmail_v1.Gmail,
    private readonly onReconnectRequired: () => void | Promise<void> = () => {},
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

  private modify(externalId: string, requestBody: gmail_v1.Schema$ModifyMessageRequest): Promise<void> {
    return this.guard(async () => {
      await this.gmail.users.messages.modify({ userId: "me", id: externalId, requestBody });
    });
  }
}
