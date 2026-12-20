import * as connectionRepo from "../repositories/connectionRepo";
import * as processedMessageRepo from "../repositories/processedMessageRepo";
import { encrypt } from "../utils/crypto";
import { MessageNotFound } from "../services/providers/types";
import type { MailProvider, SavedReplyDraft } from "../services/providers/types";
import { runtime } from "./runtime";

// The conformance probe: what Hina's conformance kit needs to call Shiori's tools without a real Gmail account. Everything
// here is inert unless the setting CONFORMANCE_PROBE is on (the kit's host turns it on; a normal install never does):
// nothing is seeded, and no connection is ever answered by the in-memory mailbox.

export const PROBE_ADDRESS = "conformance-probe@invalid";
export const PROBE_MESSAGE_ID = "conformance-probe-message";

const enabled = (): boolean => runtime().settings.conformanceProbe === true;

/** True for the probe's connection, and only while the setting is on. */
export const isProbeConnection = (connection: { address: string }): boolean =>
  enabled() && connection.address === PROBE_ADDRESS;

// Seeds, for the caller's account in the caller's workspace and nowhere else, one connection at the probe address (tokens
// that are encrypted like real ones but open nothing) and one processed message that is noise and not archived. Safe to
// run on every request: what exists is left as it is.
export async function seedProbe(account: { id: string }): Promise<void> {
  if (!enabled()) return;
  const connection = await connectionRepo.ensureFixed(account.id, {
    address: PROBE_ADDRESS,
    // One per account: the database refuses a second connection with the same provider account id in a workspace.
    providerAccountId: `conformance-probe:${account.id}`,
    accessToken: encrypt("conformance-probe-access-token"),
    refreshToken: encrypt("conformance-probe-refresh-token"),
  });
  await processedMessageRepo.seedIfMissing(connection.id, PROBE_MESSAGE_ID, {
    subject: "Conformance probe message",
    from: "probe@probe.invalid",
    snippet: "A message for the conformance kit.",
    category: "probe",
    type: "primary",
    action: "noise",
  });
}

// A mailbox that lives in memory and holds one message. No network, no state between calls (draft ids are derived from the
// message id), so a repeat of any call gives the same answer. Same errors as Gmail for an unknown message.
export class FakeMailbox implements MailProvider {
  readonly provider = "gmail" as const;
  readonly capabilities = { canDraft: true };

  private known(externalId: string): void {
    if (externalId !== PROBE_MESSAGE_ID) throw new MessageNotFound();
  }

  async *fetchMessages(): AsyncGenerator<never[]> {
    // Nothing to fetch: the one message is seeded, not downloaded.
  }
  async countMessages(): Promise<number> {
    return 1;
  }
  async getMessage(externalId: string) {
    this.known(externalId);
    return {
      externalId,
      subject: "Conformance probe message",
      from: "Probe <probe@probe.invalid>",
      body: "A message for the conformance kit.",
      snippet: "A message for the conformance kit.",
    };
  }
  async ensureLabel(name: string): Promise<string | null> {
    return `Label_probe_${name.replace(/[^A-Za-z0-9]/g, "_")}`;
  }
  async applyLabel(externalId: string): Promise<void> {
    this.known(externalId);
  }
  async removeLabel(externalId: string): Promise<void> {
    this.known(externalId);
  }
  async archive(externalId: string): Promise<string[]> {
    this.known(externalId);
    return ["INBOX"];
  }
  async unarchive(externalId: string): Promise<void> {
    this.known(externalId);
  }
  async star(externalId: string): Promise<void> {
    this.known(externalId);
  }
  async unstar(externalId: string): Promise<void> {
    this.known(externalId);
  }
  async saveReplyDraft(externalId: string, _draft: { body: string }, existingDraftId?: string): Promise<SavedReplyDraft> {
    this.known(externalId);
    const draftId = `probe-draft-${externalId}`;
    return { draftId, openUrl: null, to: "probe@probe.invalid", updated: existingDraftId === draftId };
  }
  async deleteReplyDraft(): Promise<void> {
    // Nothing is stored here, so there is nothing to delete.
  }
  async replyAddress(externalId: string): Promise<string | null> {
    this.known(externalId);
    return "probe@probe.invalid";
  }
}
