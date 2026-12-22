import crypto from "crypto";
import { prisma } from "../module/db";
import { LoginIdentity } from "../generated/prisma/client";
import { LoginKind } from "../generated/prisma/enums";
import { isUuid } from "../types/ids";
import { workspaceOfAccount } from "./workspace";

export type { LoginIdentity };

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

// Password-login subjects are emails: always lowercased and trimmed. Google subjects are opaque ids.
const normalizeEmail = (email: string) => email.trim().toLowerCase();
const normalizeSubject = (kind: LoginKind, subject: string) =>
  kind === "password" ? normalizeEmail(subject) : subject;

const sha256 = (raw: string) => crypto.createHash("sha256").update(raw).digest("hex");

export const findByKindSubject = (
  kind: LoginKind,
  subject: string,
): Promise<LoginIdentity | null> =>
  prisma.loginIdentity.findUnique({
    where: { kind_subject: { kind, subject: normalizeSubject(kind, subject) } },
  });

export const findPasswordByEmail = (email: string) => findByKindSubject("password", email);

// Sign-up creates the identity WITHOUT a password: the hash waits on the verification token
// (`createVerificationToken(id, pendingHash)`) and is applied only when that token is consumed.
// `passwordHash` here is for callers that already hold a verified hash (and the repo tests).
export const createPassword = async (
  accountId: string,
  email: string,
  passwordHash?: string,
): Promise<LoginIdentity> =>
  prisma.loginIdentity.create({
    data: {
      workspaceId: await workspaceOfAccount(accountId),
      accountId,
      kind: "password",
      subject: normalizeEmail(email),
      email: normalizeEmail(email),
      passwordHash: passwordHash ?? null,
    },
  });

// Google only signs people in once it reports the email as verified, so the identity starts verified.
// The subject is the Google `sub`; the (lowercased) email is kept alongside for display.
export const createGoogle = async (
  accountId: string,
  googleSub: string,
  email: string,
): Promise<LoginIdentity> =>
  prisma.loginIdentity.create({
    data: {
      workspaceId: await workspaceOfAccount(accountId),
      accountId,
      kind: "google",
      subject: googleSub,
      email: normalizeEmail(email),
      emailVerifiedAt: new Date(),
    },
  });

// The subject is the Hina user id. Hina's token carries no email.
export const createHina = async (accountId: string, hinaUserId: string): Promise<LoginIdentity> =>
  prisma.loginIdentity.create({
    data: { workspaceId: await workspaceOfAccount(accountId), accountId, kind: "hina", subject: hinaUserId },
  });

export const removeHina = async (accountId: string): Promise<number> =>
  isUuid(accountId) ? (await prisma.loginIdentity.deleteMany({ where: { accountId, kind: "hina" } })).count : 0;

// Test-only: the app verifies through verifyWithToken (token + identity in one transaction).
export const markVerified = (identityId: string) =>
  prisma.loginIdentity.updateMany({
    where: { id: identityId, emailVerifiedAt: null },
    data: { emailVerifiedAt: new Date() },
  });

// Returns the raw token (for the link); only its sha256 is stored.
export const createVerificationToken = async (
  identityId: string,
  pendingPasswordHash?: string,
): Promise<string> => {
  const identity = isUuid(identityId)
    ? await prisma.loginIdentity.findUnique({
        where: { id: identityId },
        select: { workspaceId: true },
      })
    : null;
  if (!identity) throw new Error("identity not found");

  const raw = crypto.randomBytes(32).toString("hex");
  await prisma.verificationToken.create({
    data: {
      workspaceId: identity.workspaceId,
      identityId,
      tokenHash: sha256(raw),
      pendingPasswordHash: pendingPasswordHash ?? null,
      expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
    },
  });
  return raw;
};

// Single use: the usedAt flip is one atomic conditional update, so concurrent callers cannot both win.
type Db = Pick<typeof prisma, "verificationToken" | "loginIdentity">;

// Test-only: the app consumes tokens through verifyWithToken, which also applies the pending password.
export const consumeVerificationToken = async (
  raw: string,
  db: Db = prisma,
): Promise<string | null> => {
  const row = await consumeToken(raw, db);
  return row?.identityId ?? null;
};

const consumeToken = async (raw: string, db: Db) => {
  if (typeof raw !== "string" || !raw) return null;
  const tokenHash = sha256(raw);
  const now = new Date();
  const { count } = await db.verificationToken.updateMany({
    where: { tokenHash, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (count !== 1) return null;
  return db.verificationToken.findFirst({
    where: { tokenHash },
    select: { identityId: true, pendingPasswordHash: true },
  });
};

// Consumes the token and, in the SAME transaction, applies the password this token carried and
// marks the identity verified. Nothing is applied if the identity is already verified (a stale
// link must never replace the password of a confirmed account). Returns whether the token was good.
export const verifyWithToken = (raw: string): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    const row = await consumeToken(raw, tx);
    if (!row) return false;
    await tx.loginIdentity.updateMany({
      where: { id: row.identityId, emailVerifiedAt: null },
      data: {
        emailVerifiedAt: new Date(),
        ...(row.pendingPasswordHash ? { passwordHash: row.pendingPasswordHash } : {}),
      },
    });
    return true;
  });

// Hashes of this identity's unused, unexpired sign-up submissions, newest first.
export const listPendingPasswordHashes = async (identityId: string, limit = 3): Promise<string[]> => {
  if (!isUuid(identityId)) return [];
  const rows = await prisma.verificationToken.findMany({
    where: {
      identityId,
      usedAt: null,
      expiresAt: { gt: new Date() },
      pendingPasswordHash: { not: null },
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { pendingPasswordHash: true },
  });
  return [...new Set(rows.map((r) => r.pendingPasswordHash!))];
};

export const listByAccount = (accountId: string): Promise<LoginIdentity[]> =>
  isUuid(accountId)
    ? prisma.loginIdentity.findMany({ where: { accountId }, orderBy: { createdAt: "asc" } })
    : Promise.resolve([]);

// A row migrated from the old profiles table is keyed by the lowercased email; the first real
// Google login re-keys it to the stable `sub`.
export const rekeyGoogleSubject = (identityId: string, googleSub: string, email: string) =>
  prisma.loginIdentity.update({
    where: { id: identityId },
    data: { subject: googleSub, email: normalizeEmail(email) },
  });

export const setEmail = (identityId: string, email: string) =>
  prisma.loginIdentity.update({ where: { id: identityId }, data: { email: normalizeEmail(email) } });

export const isUniqueViolation = (e: unknown) =>
  (e as { code?: string })?.code === "P2002" || /Unique constraint/i.test((e as Error)?.message ?? "");
