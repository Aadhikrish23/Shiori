import crypto from "crypto";
import { prisma } from "../db/prisma";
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

export const createPassword = async (
  accountId: string,
  email: string,
  passwordHash: string,
): Promise<LoginIdentity> =>
  prisma.loginIdentity.create({
    data: {
      workspaceId: await workspaceOfAccount(accountId),
      accountId,
      kind: "password",
      subject: normalizeEmail(email),
      passwordHash,
    },
  });

// Google only signs people in once it reports the email as verified, so the identity starts verified.
// The email itself is not stored: the Google `sub` is the identity.
export const createGoogle = async (
  accountId: string,
  googleSub: string,
  _email: string,
): Promise<LoginIdentity> =>
  prisma.loginIdentity.create({
    data: {
      workspaceId: await workspaceOfAccount(accountId),
      accountId,
      kind: "google",
      subject: googleSub,
      emailVerifiedAt: new Date(),
    },
  });

export const markVerified = (identityId: string) =>
  prisma.loginIdentity.updateMany({
    where: { id: identityId, emailVerifiedAt: null },
    data: { emailVerifiedAt: new Date() },
  });

// Returns the raw token (for the link); only its sha256 is stored.
export const createVerificationToken = async (identityId: string): Promise<string> => {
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
      expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
    },
  });
  return raw;
};

// Single use: the usedAt flip is one atomic conditional update, so concurrent callers cannot both win.
export const consumeVerificationToken = async (raw: string): Promise<string | null> => {
  if (typeof raw !== "string" || !raw) return null;
  const tokenHash = sha256(raw);
  const now = new Date();
  const { count } = await prisma.verificationToken.updateMany({
    where: { tokenHash, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (count !== 1) return null;
  const row = await prisma.verificationToken.findFirst({
    where: { tokenHash },
    select: { identityId: true },
  });
  return row?.identityId ?? null;
};

export const listByAccount = (accountId: string): Promise<LoginIdentity[]> =>
  isUuid(accountId)
    ? prisma.loginIdentity.findMany({ where: { accountId }, orderBy: { createdAt: "asc" } })
    : Promise.resolve([]);

// A row migrated from the old profiles table is keyed by the lowercased email; the first real
// Google login re-keys it to the stable `sub`.
export const rekeyGoogleSubject = (identityId: string, googleSub: string) =>
  prisma.loginIdentity.update({ where: { id: identityId }, data: { subject: googleSub } });

export const isUniqueViolation = (e: unknown) =>
  (e as { code?: string })?.code === "P2002" || /Unique constraint/i.test((e as Error)?.message ?? "");
