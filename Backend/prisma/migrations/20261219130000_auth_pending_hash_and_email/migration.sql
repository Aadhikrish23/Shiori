-- Auth hardening, additive.
-- 1. A password submitted at sign-up waits on its own verification token until the email is confirmed, so
--    nobody can pre-register an address with their password and keep it after the owner verifies.
-- 2. login_identities keep the (lowercased) email next to the subject: a Google identity is keyed by the
--    stable `sub`, which is not an address.
ALTER TABLE "verification_tokens" ADD COLUMN IF NOT EXISTS "pending_password_hash" TEXT;
ALTER TABLE "login_identities" ADD COLUMN IF NOT EXISTS "email" TEXT;

UPDATE "login_identities"
   SET "email" = lower("subject")
 WHERE "email" IS NULL
   AND ("kind" = 'password' OR ("kind" = 'google' AND "subject" LIKE '%@%'));
