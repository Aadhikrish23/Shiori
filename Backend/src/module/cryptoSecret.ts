import { randomBytes } from "node:crypto";
import type { FilesApi } from "./contract";
import { SettingsError } from "./settings";

// The key that encrypts the stored Gmail tokens. A configured one wins; otherwise Shiori makes one on first start and
// keeps it in its own files folder, which therefore has to be backed up with the database. A value that cannot be read
// or is damaged stops the start: writing a new one over it would lose every connected mailbox.
const FILE = "keys/crypto-secret";

export async function resolveCryptoSecret(configured: string | undefined, files: FilesApi): Promise<string> {
  if (configured !== undefined && configured.trim() !== "") return configured;
  const stored = await files.get(FILE);
  if (stored) {
    const secret = Buffer.from(stored).toString();
    if (Buffer.byteLength(secret) !== 32) throw new SettingsError(`The stored encryption secret is not 32 bytes: restore ${FILE} in Shiori's files folder from a backup`);
    return secret;
  }
  const made = randomBytes(16).toString("hex");
  await files.put(FILE, Buffer.from(made));
  return made;
}
