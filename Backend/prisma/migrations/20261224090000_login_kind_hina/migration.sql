-- Sign in with Hina (standalone, optional): a third way to sign in, kept in the same login_identities table.
-- Additive and re-runnable (IF NOT EXISTS). The new value is not used anywhere in this file, so it is safe in the host's
-- one transaction (a value added in a transaction cannot be used before the commit).
ALTER TYPE "LoginKind" ADD VALUE IF NOT EXISTS 'hina';
