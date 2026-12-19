export type ProviderMessage = {
  externalId: string;
  subject: string;
  sender: string;
  snippet: string;
};

export interface MailProvider {
  readonly provider: "gmail";
  fetchMessages(range: { start: Date; end: Date }): AsyncGenerator<ProviderMessage[]>;
  countMessages(): Promise<number>;
  getMessage(externalId: string): Promise<{
    externalId: string;
    subject: string;
    from: string;
    body: string;
    snippet: string;
  }>;
  ensureLabel(name: string): Promise<string | null>;
  applyLabel(externalId: string, labelId: string): Promise<void>;
  /** Removes the message from the inbox; returns its label ids from before the change. */
  archive(externalId: string): Promise<string[]>;
  unarchive(externalId: string, labelIds: string[]): Promise<void>;
  star(externalId: string): Promise<void>;
  unstar(externalId: string): Promise<void>;
}

// Thrown when the mailbox says the message does not exist (deleted there, or a wrong id).
export class MessageNotFound extends Error {
  constructor() {
    super("Message not found");
    this.name = "MessageNotFound";
  }
}

// Thrown when Google says the grant is gone (invalid_grant, or 401 after a refresh).
export class ReconnectRequired extends Error {
  constructor() {
    super("Reconnect required");
    this.name = "ReconnectRequired";
  }
}
