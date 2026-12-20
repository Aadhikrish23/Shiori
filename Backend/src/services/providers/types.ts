export type ProviderMessage = {
  externalId: string;
  subject: string;
  sender: string;
  snippet: string;
};

// What a provider can do beyond reading and filing. Every provider states it, so callers never guess.
export type ProviderCapabilities = { canDraft: boolean };

// What `saveReplyDraft` reports: ids and a link only, never the text.
export type SavedReplyDraft = {
  draftId: string;
  openUrl: string | null;
  to: string;
  /** true when an existing draft was updated, false when a new one was created. */
  updated: boolean;
};

export interface MailProvider {
  readonly provider: "gmail";
  readonly capabilities: ProviderCapabilities;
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
  /** Takes one label (by id) off the message; the message and its other labels are untouched. */
  removeLabel(externalId: string, labelId: string): Promise<void>;
  /** Removes the message from the inbox; returns its label ids from before the change. */
  archive(externalId: string): Promise<string[]>;
  unarchive(externalId: string, labelIds: string[]): Promise<void>;
  star(externalId: string): Promise<void>;
  unstar(externalId: string): Promise<void>;
  /**
   * Saves `draft.body` as a plain-text reply to the message, in the same mailbox and thread. Updates
   * `existingDraftId` when it still exists, otherwise creates one. Never sends. Only providers with
   * `capabilities.canDraft` implement it.
   */
  saveReplyDraft?(
    externalId: string,
    draft: { body: string },
    existingDraftId?: string,
  ): Promise<SavedReplyDraft>;
  /** Deletes one draft this app saved, by the id `saveReplyDraft` returned. A draft that is already gone is not an error. */
  deleteReplyDraft?(draftId: string): Promise<void>;
  /** The bare address `saveReplyDraft` would address the reply to (Reply-To, else From), or null when there is none. */
  replyAddress?(externalId: string): Promise<string | null>;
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

// Thrown when the provider has no way to save a reply draft (capabilities.canDraft is false).
export class DraftNotSupported extends Error {
  constructor() {
    super("This mailbox cannot save reply drafts");
    this.name = "DraftNotSupported";
  }
}

// Thrown when the original message has no usable address to reply to.
export class NoReplyAddress extends Error {
  constructor() {
    super("No address to reply to");
    this.name = "NoReplyAddress";
  }
}
