import { errorFields } from "../utils/logFields";
import { consoleLogger } from "../standalone/logger";
import { google } from "googleapis";
import { config } from "../config";
import * as accountRepo from "../repositories/accountRepo";
import * as identityRepo from "../repositories/identityRepo";
import type { Account } from "../repositories/accountRepo";
import { hashPassword, verifyPassword } from "./passwordService";
import { canSendMail, sendMail } from "./mailer";

export type AuthErrorCode =
  | "invalid" //            wrong email or password (same for both)
  | "unverified" //         right password, email link not clicked yet
  | "weak" //               password shorter than the minimum
  | "bad_input" //          missing or malformed fields
  | "google_unverified"; // Google did not vouch for the email

export class AuthError extends Error {
  constructor(public readonly code: AuthErrorCode, message?: string) {
    super(message ?? code);
    this.name = "AuthError";
  }
}

export const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 256; // scrypt on a megabyte of input is a cheap way to burn CPU
const MAX_EMAIL_LENGTH = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalizeEmail = (email: unknown): string => {
  if (typeof email !== "string") throw new AuthError("bad_input", "Enter a valid email address.");
  const e = email.trim().toLowerCase();
  if (e.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(e)) {
    throw new AuthError("bad_input", "Enter a valid email address.");
  }
  return e;
};

// A throwaway hash, built on first use, that unknown-email logins verify against so they cost
// the same as a wrong password.
let dummyHash: Promise<string> | null = null;
const getDummyHash = () => {
  dummyHash ??= hashPassword("shiori-dummy-password").catch((e) => {
    dummyHash = null; // do not cache a failure: the next call retries
    throw e;
  });
  return dummyHash;
};

// ---------- password ----------

// The token carries the password submitted with it: it only becomes the identity's password when this
// very token is consumed. Mail is fire-and-forget so a mail failure (or its latency) cannot tell a
// caller whether the address already existed; failures are logged without the link.
const sendVerification = async (identityId: string, email: string, pendingHash: string) => {
  const token = await identityRepo.createVerificationToken(identityId, pendingHash);
  if (!canSendMail()) {
    // SMTP is not implemented, so outside development nothing can be sent. The caller still gets the
    // same 201; the operator gets this one line (no address, no link).
    console.error(
      "Password sign-up cannot send its verification mail: SMTP is not implemented, so outside development only Google sign-in works (see Backend/README.md).",
    );
    return;
  }
  const link = `${config.backendUrl}/api/auth/verify?token=${token}`;
  sendMail(
    email,
    "Confirm your Shiori email",
    `Open this link to confirm your email address (valid for 24 hours):\n\n${link}\n\nIf you did not sign up, ignore this message.`,
  ).catch((e) => consoleLogger.error("Verification mail failed", errorFields(e)));
};

// Succeeds the same way whether or not the email is already registered, so the caller learns nothing.
export const registerWithPassword = async (input: {
  email: string;
  password: string;
  displayName?: string;
}): Promise<void> => {
  const email = normalizeEmail(input?.email);
  const password = input?.password;
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw new AuthError("weak", `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new AuthError("bad_input", "Password is too long.");
  }
  const displayName =
    typeof input.displayName === "string" && input.displayName.trim()
      ? input.displayName.trim().slice(0, 100)
      : undefined;

  // Hash before the lookup so a new and an existing email take about the same time.
  const hash = await hashPassword(password);

  const existing = await identityRepo.findPasswordByEmail(email);
  if (existing) {
    // A verified address is left alone. An unverified one gets a new token holding THIS submission's
    // hash; older tokens keep their own hashes, and the identity itself still has no password.
    if (!existing.emailVerifiedAt) await sendVerification(existing.id, email, hash);
    return;
  }

  const account = await accountRepo.create({ displayName });
  let identity;
  try {
    identity = await identityRepo.createPassword(account.id, email);
  } catch (e) {
    await accountRepo.remove(account.id);
    if (identityRepo.isUniqueViolation(e)) {
      // Lost a race with a concurrent sign-up for the same email: behave as if it already existed.
      const winner = await identityRepo.findPasswordByEmail(email);
      if (winner && !winner.emailVerifiedAt) await sendVerification(winner.id, email, hash);
      return;
    }
    throw e;
  }
  await sendVerification(identity.id, email, hash);
};

export const loginWithPassword = async (
  email: string,
  password: string,
): Promise<{ account: Account }> => {
  let normalized: string | null = null;
  try {
    normalized = normalizeEmail(email);
  } catch {
    /* falls through to the dummy verify below */
  }
  const pw = typeof password === "string" && password.length <= MAX_PASSWORD_LENGTH ? password : "";

  const identity = normalized ? await identityRepo.findPasswordByEmail(normalized) : null;

  // Who can sign in, and as what: a verified identity checks its own hash; an unverified one checks the
  // hashes waiting on its live verification tokens. With nothing to check, a dummy hash is verified so
  // an unknown email costs the same as a wrong password.
  const verified = !!identity?.emailVerifiedAt && !!identity.passwordHash;
  let candidates: string[] = [];
  if (identity && verified) candidates = [identity.passwordHash!];
  else if (identity) candidates = await identityRepo.listPendingPasswordHashes(identity.id);
  const hasReal = candidates.length > 0;
  if (!hasReal) candidates = [await getDummyHash()];

  let matched = false;
  for (const hash of candidates) {
    if (await verifyPassword(pw, hash)) {
      matched = true;
      break;
    }
  }
  // A match against the dummy never counts.
  if (!identity || !hasReal || !matched) {
    throw new AuthError("invalid", "Incorrect email or password.");
  }
  if (!verified) {
    throw new AuthError("unverified", "Confirm your email first. Check your inbox for the link.");
  }
  const account = await accountRepo.findById(identity.accountId);
  if (!account) throw new AuthError("invalid", "Incorrect email or password.");
  return { account };
};

export const verifyEmail = async (rawToken: string): Promise<boolean> => {
  return identityRepo.verifyWithToken(rawToken);
};

// ---------- Google sign-in ----------

export type GoogleProfile = {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
};

// The one network seam of Google login; tests replace it.
export interface GoogleLoginClient {
  exchangeCode(code: string): Promise<GoogleProfile>;
}

const newOAuthClient = () =>
  new google.auth.OAuth2(config.gmailClientId, config.gmailClientSecret, config.googleLoginRedirectUri);

const realGoogleClient: GoogleLoginClient = {
  async exchangeCode(code) {
    const client = newOAuthClient();
    const { tokens } = await client.getToken(code);
    if (!tokens.id_token) throw new Error("Google returned no id_token");
    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: config.gmailClientId,
    });
    const p = ticket.getPayload();
    if (!p?.sub || !p.email) throw new Error("Google profile is incomplete");
    return { sub: p.sub, email: p.email, emailVerified: p.email_verified === true, name: p.name };
  },
};

let googleClient: GoogleLoginClient = realGoogleClient;
export const setGoogleLoginClient = (c: GoogleLoginClient | null) => {
  googleClient = c ?? realGoogleClient;
};

// Identity scopes only: this grants no access to anyone's mail.
export const getGoogleLoginUrl = (state: string) =>
  newOAuthClient().generateAuthUrl({
    scope: ["openid", "email", "profile"],
    include_granted_scopes: false,
    prompt: "select_account",
    state,
  });

export const loginWithGoogle = async (code: string): Promise<Account> => {
  const profile = await googleClient.exchangeCode(code);

  // Refuse before touching the database: an unverified email proves nothing.
  if (profile?.emailVerified !== true) {
    throw new AuthError("google_unverified", "Google has not verified this email address.");
  }
  if (typeof profile.sub !== "string" || !profile.sub || typeof profile.email !== "string") {
    throw new AuthError("bad_input", "Google profile is incomplete.");
  }
  const email = profile.email.trim().toLowerCase();

  // 1. the stable Google id
  let identity = await identityRepo.findByKindSubject("google", profile.sub);

  // 2. a row migrated from the old single-Gmail profiles, keyed by the lowercased email
  if (!identity) {
    const migrated = await identityRepo.findByKindSubject("google", email);
    if (migrated) {
      identity = await identityRepo.rekeyGoogleSubject(migrated.id, profile.sub, email);
    }
  }

  if (identity) {
    const account = await accountRepo.findById(identity.accountId);
    if (!account) throw new AuthError("invalid");
    if (!identity.email) await identityRepo.setEmail(identity.id, email);
    return account;
  }

  // 3. a new person. A password account with the same email is deliberately NOT linked.
  const name = profile.name?.trim();
  const account = await accountRepo.create({ displayName: name || email });
  try {
    await identityRepo.createGoogle(account.id, profile.sub, email);
  } catch (e) {
    await accountRepo.remove(account.id);
    if (identityRepo.isUniqueViolation(e)) {
      const winner = await identityRepo.findByKindSubject("google", profile.sub);
      const existing = winner && (await accountRepo.findById(winner.accountId));
      if (existing) return existing;
    }
    throw e;
  }
  return account;
};

// ---------- what the session exposes ----------

export type AccountView = {
  id: string;
  workspaceId: string;
  email: string | null;
  displayName: string | null;
  plan: "free" | "premium";
};

// The login email: the password identity's address, else the Google identity's.
export const getAccountView = async (accountId: string): Promise<AccountView | null> => {
  const account = await accountRepo.findById(accountId);
  if (!account) return null;
  const identities = await identityRepo.listByAccount(account.id);
  const pw = identities.find((i) => i.kind === "password");
  const google = identities.find((i) => i.kind === "google");
  return {
    id: account.id,
    workspaceId: account.workspaceId,
    email: pw?.email ?? google?.email ?? null,
    displayName: account.displayName,
    plan: account.plan as "free" | "premium",
  };
};
