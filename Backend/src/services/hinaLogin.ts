// Standalone only: who a Hina user is in Shiori. Matched by Hina user id alone, never by email (the token has none, and
// accounts are never merged on an address).
import * as accountRepo from "../repositories/accountRepo";
import type { Account } from "../repositories/accountRepo";
import * as identityRepo from "../repositories/identityRepo";

export class HinaTakenError extends Error {
  constructor() {
    super("that Hina user is linked to another account");
    this.name = "HinaTakenError";
  }
}

export const findHinaAccount = async (userId: string): Promise<Account | null> => {
  const identity = await identityRepo.findByKindSubject("hina", userId);
  return identity ? accountRepo.findById(identity.accountId) : null;
};

/** Signs a Hina user in (creating an account the first time), or attaches them to `link.accountId`. */
export const loginWithHina = async (userId: string, link?: { accountId: string }): Promise<Account> => {
  const sameAsLink = (account: Account) => {
    if (link && account.id !== link.accountId) throw new HinaTakenError();
    return account;
  };

  const existing = await findHinaAccount(userId);
  if (existing) return sameAsLink(existing);

  const account = link ? await accountRepo.findById(link.accountId) : await accountRepo.create({});
  if (!account) throw new Error("the account to link no longer exists");
  try {
    await identityRepo.createHina(account.id, userId);
  } catch (e) {
    if (!link) await accountRepo.remove(account.id);
    if (!identityRepo.isUniqueViolation(e)) throw e;
    // Lost a race for the same Hina user.
    const winner = await findHinaAccount(userId);
    if (!winner) throw e;
    return sameAsLink(winner);
  }
  return account;
};

/** Whether Hina is attached, and whether it can be taken off: never the account's last way to sign in. */
export const hinaLinkStatus = async (accountId: string) => {
  const identities = await identityRepo.listByAccount(accountId);
  const linked = identities.some((i) => i.kind === "hina");
  const other = identities.some((i) => i.kind === "google" || (i.kind === "password" && !!i.emailVerifiedAt));
  return { linked, canUnlink: linked && other };
};

/** False when Hina is the only way in. */
export const unlinkHina = async (accountId: string): Promise<boolean> => {
  const { linked, canUnlink } = await hinaLinkStatus(accountId);
  if (linked && !canUnlink) return false;
  await identityRepo.removeHina(accountId);
  return true;
};
