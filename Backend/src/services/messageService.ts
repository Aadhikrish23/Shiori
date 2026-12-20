import * as processedMessageRepo from "../repositories/processedMessageRepo";
import { providerFor } from "./providers";
import type { MailProvider } from "./providers";

// Archive / star orchestration for one message of one connection: talk to the mailbox through its
// provider, then record the result. Callers that already hold the provider (the job) pass it in;
// everyone else gets one built from the connection.
// There is no record that this message was archived by us, so there is nothing to restore.
export class NoArchivedRecord extends Error {
  constructor() {
    super("No archived record found for this message");
    this.name = "NoArchivedRecord";
  }
}

type ProviderFactory = (connectionId: string) => Promise<MailProvider>;

// Tests swap in a fake mailbox here; production always uses the real provider.
let factory: ProviderFactory | null = null;
export const setProviderFactory = (fake: ProviderFactory | null) => {
  factory = fake;
};

export const getProvider = (connectionId: string): Promise<MailProvider> =>
  (factory ?? providerFor)(connectionId);

const providerOr = (connectionId: string, provider?: MailProvider) =>
  provider ?? getProvider(connectionId);

export async function star(connectionId: string, externalId: string, provider?: MailProvider) {
  const p = await providerOr(connectionId, provider);
  await p.star(externalId);
  await processedMessageRepo.setImportant(connectionId, externalId, true);
}

export async function unstar(connectionId: string, externalId: string, provider?: MailProvider) {
  const p = await providerOr(connectionId, provider);
  await p.unstar(externalId);
  await processedMessageRepo.setImportant(connectionId, externalId, false);
}

// Archiving keeps the labels the message had (to restore on unarchive) and removes the star.
export async function archive(connectionId: string, externalId: string, provider?: MailProvider) {
  const p = await providerOr(connectionId, provider);
  const originalLabels = await p.archive(externalId);
  await processedMessageRepo.saveArchived(connectionId, externalId, originalLabels);
  await unstar(connectionId, externalId, p);
}

export async function unarchive(connectionId: string, externalId: string, provider?: MailProvider) {
  const record = await processedMessageRepo.findByMessage(connectionId, externalId);
  if (!record) {
    throw new NoArchivedRecord();
  }
  const p = await providerOr(connectionId, provider);
  await p.unarchive(externalId, record.originalLabels || []);
  await processedMessageRepo.setUnarchived(connectionId, externalId);
}
