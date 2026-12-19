-- Accounts and connections: split `profiles` into accounts (the person), login_identities (how they sign in)
-- and connections (a mailbox). Existing rows move instead of being dropped:
--   * the old profile id is reused as BOTH the account id and the connection id, so labels.user_id and
--     processed_emails.user_id values stay valid after the rename;
--   * workspace_id becomes `uuid not null` everywhere (accounts get a generated one, the rest copy it).
-- Host rules: one transaction (no BEGIN/COMMIT, no CONCURRENTLY), unqualified names (search_path decides the schema).
-- Re-runnable: every structural statement is guarded and the data section only runs while `profiles` exists.

-- Enums
DO $$ BEGIN CREATE TYPE "LoginKind" AS ENUM ('password', 'google'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "Provider" AS ENUM ('gmail'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "ConnectionStatus" AS ENUM ('active', 'needs_reconnect'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- New tables
CREATE TABLE IF NOT EXISTS "accounts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "display_name" TEXT,
    "plan" "Plan" NOT NULL DEFAULT 'free',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "login_identities" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "kind" "LoginKind" NOT NULL,
    "subject" TEXT NOT NULL,
    "password_hash" TEXT,
    "email_verified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_identities_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "verification_tokens" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_tokens_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "connections" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "provider" "Provider" NOT NULL,
    "display_name" TEXT,
    "address" TEXT NOT NULL,
    "provider_account_id" TEXT NOT NULL,
    "access_token" TEXT NOT NULL,
    "refresh_token" TEXT NOT NULL,
    "token_expires_at" TIMESTAMP(3),
    "sync_cursor" TEXT,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'active',
    "current_job_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "schedule_enabled" BOOLEAN NOT NULL DEFAULT false,
    "schedule_type" "ScheduleType" NOT NULL DEFAULT 'interval',
    "interval_minutes" INTEGER NOT NULL DEFAULT 5,
    "daily_interval" INTEGER NOT NULL DEFAULT 1,
    "daily_time" TEXT NOT NULL DEFAULT '09:00',
    "last_scheduled_run_at" TIMESTAMP(3),
    "last_manual_run_at" TIMESTAMP(3),
    "last_processed_at" TIMESTAMP(3),
    "last_processed_count" INTEGER NOT NULL DEFAULT 0,
    "is_running" BOOLEAN NOT NULL DEFAULT false,
    "running_type" "RunningType",

    CONSTRAINT "connections_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "label_connections" (
    "workspace_id" UUID NOT NULL,
    "label_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "opted_out" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "label_connections_pkey" PRIMARY KEY ("label_id","connection_id")
);

-- Indexes on the new tables
CREATE INDEX IF NOT EXISTS "accounts_workspace_id_idx" ON "accounts"("workspace_id");
CREATE INDEX IF NOT EXISTS "login_identities_workspace_id_account_id_idx" ON "login_identities"("workspace_id", "account_id");
CREATE UNIQUE INDEX IF NOT EXISTS "login_identities_kind_subject_key" ON "login_identities"("kind", "subject");
CREATE INDEX IF NOT EXISTS "verification_tokens_workspace_id_identity_id_idx" ON "verification_tokens"("workspace_id", "identity_id");
CREATE INDEX IF NOT EXISTS "verification_tokens_token_hash_idx" ON "verification_tokens"("token_hash");
CREATE INDEX IF NOT EXISTS "connections_workspace_id_account_id_idx" ON "connections"("workspace_id", "account_id");
CREATE INDEX IF NOT EXISTS "connections_schedule_enabled_idx" ON "connections"("schedule_enabled");
CREATE UNIQUE INDEX IF NOT EXISTS "connections_provider_provider_account_id_key" ON "connections"("provider", "provider_account_id");
CREATE INDEX IF NOT EXISTS "label_connections_workspace_id_connection_id_idx" ON "label_connections"("workspace_id", "connection_id");

-- Foreign keys on the new tables (each guarded: re-adding raises duplicate_object)
DO $$
BEGIN
  BEGIN
    ALTER TABLE "login_identities" ADD CONSTRAINT "login_identities_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN
    ALTER TABLE "verification_tokens" ADD CONSTRAINT "verification_tokens_identity_id_fkey" FOREIGN KEY ("identity_id") REFERENCES "login_identities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN
    ALTER TABLE "connections" ADD CONSTRAINT "connections_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;

-- ===== DATA SECTION (runs only while the old `profiles` table exists) =====
DO $$
BEGIN
  IF to_regclass('profiles') IS NULL THEN
    RETURN;
  END IF;

  -- 1. One account, one google identity and one connection per profile; the profile id is reused for account AND connection.
  INSERT INTO "accounts" ("id", "plan", "created_at")
  SELECT p."id", p."plan", now() FROM "profiles" p
  ON CONFLICT ("id") DO NOTHING;

  INSERT INTO "login_identities" ("id", "workspace_id", "account_id", "kind", "subject", "email_verified_at", "created_at")
  SELECT gen_random_uuid(), a."workspace_id", p."id", 'google', lower(btrim(p."email")), now(), now()
  FROM "profiles" p JOIN "accounts" a ON a."id" = p."id"
  ON CONFLICT ("kind", "subject") DO NOTHING;

  INSERT INTO "connections" (
    "id", "workspace_id", "account_id", "provider", "address", "provider_account_id",
    "access_token", "refresh_token", "status", "current_job_id",
    "schedule_enabled", "schedule_type", "interval_minutes", "daily_interval", "daily_time",
    "last_scheduled_run_at", "last_manual_run_at", "last_processed_at", "last_processed_count",
    "is_running", "running_type"
  )
  SELECT
    p."id", a."workspace_id", p."id", 'gmail', p."email", p."email",
    p."accessToken", p."refreshToken", 'active', p."currentJobId",
    p."scheduleEnabled", p."scheduleType", p."intervalMinutes", p."dailyInterval", p."dailyTime",
    p."lastScheduledRunAt", p."lastManualRunAt", p."lastProcessedAt", p."lastProcessedCount",
    p."isRunning", p."runningType"
  FROM "profiles" p JOIN "accounts" a ON a."id" = p."id"
  ON CONFLICT ("id") DO NOTHING;

  -- 2. processed_emails -> processed_messages (user_id -> connection_id, message_id -> external_id)
  ALTER TABLE "processed_emails" ADD COLUMN "workspace_id" UUID;
  UPDATE "processed_emails" e SET "workspace_id" = c."workspace_id" FROM "connections" c WHERE c."id" = e."userId";
  ALTER TABLE "processed_emails" ALTER COLUMN "workspace_id" SET NOT NULL;
  ALTER TABLE "processed_emails" DROP COLUMN "workspaceId";

  ALTER TABLE "processed_emails" DROP CONSTRAINT "processed_emails_userId_fkey";
  DROP INDEX "processed_emails_userId_action_idx";
  DROP INDEX "processed_emails_userId_type_idx";
  DROP INDEX "processed_emails_userId_processedAt_idx";
  DROP INDEX "processed_emails_userId_isArchived_isImportant_idx";
  DROP INDEX "processed_emails_userId_messageId_key";

  ALTER TABLE "processed_emails" RENAME COLUMN "userId" TO "connection_id";
  ALTER TABLE "processed_emails" RENAME COLUMN "messageId" TO "external_id";
  ALTER TABLE "processed_emails" RENAME COLUMN "isArchived" TO "is_archived";
  ALTER TABLE "processed_emails" RENAME COLUMN "isImportant" TO "is_important";
  ALTER TABLE "processed_emails" RENAME COLUMN "originalLabels" TO "original_labels";
  ALTER TABLE "processed_emails" RENAME COLUMN "processedAt" TO "processed_at";
  ALTER TABLE "processed_emails" ADD COLUMN "conversation_id" TEXT;
  ALTER TABLE "processed_emails" ADD COLUMN "received_at" TIMESTAMP(3);
  ALTER TABLE "processed_emails" RENAME TO "processed_messages";
  ALTER INDEX "processed_emails_pkey" RENAME TO "processed_messages_pkey";

  CREATE INDEX "processed_messages_workspace_id_connection_id_idx" ON "processed_messages"("workspace_id", "connection_id");
  CREATE INDEX "processed_messages_connection_id_action_idx" ON "processed_messages"("connection_id", "action");
  CREATE INDEX "processed_messages_connection_id_type_idx" ON "processed_messages"("connection_id", "type");
  CREATE INDEX "processed_messages_connection_id_processed_at_idx" ON "processed_messages"("connection_id", "processed_at");
  CREATE INDEX "processed_messages_connection_id_is_archived_is_important_idx" ON "processed_messages"("connection_id", "is_archived", "is_important");
  CREATE UNIQUE INDEX "processed_messages_connection_id_external_id_key" ON "processed_messages"("connection_id", "external_id");
  ALTER TABLE "processed_messages" ADD CONSTRAINT "processed_messages_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

  -- 3. labels: user_id -> account_id (same value, because the account id is the old profile id)
  ALTER TABLE "labels" ADD COLUMN "workspace_id" UUID;
  UPDATE "labels" l SET "workspace_id" = a."workspace_id" FROM "accounts" a WHERE a."id" = l."userId";
  ALTER TABLE "labels" ALTER COLUMN "workspace_id" SET NOT NULL;
  ALTER TABLE "labels" DROP COLUMN "workspaceId";

  ALTER TABLE "labels" DROP CONSTRAINT "labels_userId_fkey";
  DROP INDEX "labels_userId_name_key";
  ALTER TABLE "labels" RENAME COLUMN "userId" TO "account_id";

  CREATE INDEX "labels_workspace_id_account_id_idx" ON "labels"("workspace_id", "account_id");
  CREATE UNIQUE INDEX "labels_account_id_name_key" ON "labels"("account_id", "name");
  ALTER TABLE "labels" ADD CONSTRAINT "labels_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

  -- 4. The old table is empty of dependents now.
  DROP TABLE "profiles";
END $$;

-- Foreign keys of label_connections (needs labels.id and connections.id, both exist at this point)
DO $$
BEGIN
  BEGIN
    ALTER TABLE "label_connections" ADD CONSTRAINT "label_connections_label_id_fkey" FOREIGN KEY ("label_id") REFERENCES "labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN
    ALTER TABLE "label_connections" ADD CONSTRAINT "label_connections_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;
