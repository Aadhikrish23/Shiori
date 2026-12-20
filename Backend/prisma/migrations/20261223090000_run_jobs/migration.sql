-- Job state in the database (phase 4), additive: one row per run of the mail job. Inside Hina there is no Redis, so the
-- status the UI polls (stage, fetched, processed) lives here in both modes; the host's job runner only triggers execution.
-- Ids and counters only: never the text of an email, a token or an address.
-- Host rules: one transaction (no BEGIN/COMMIT, no CONCURRENTLY), unqualified names (search_path decides the schema).
-- Re-runnable: every statement is guarded.

DO $$ BEGIN
    CREATE TYPE "RunState" AS ENUM ('waiting', 'active', 'completed', 'failed');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "run_jobs" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "job_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "state" "RunState" NOT NULL DEFAULT 'waiting',
    "priority" INTEGER,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "payload" JSONB NOT NULL,
    "stage" TEXT,
    "fetched" INTEGER NOT NULL DEFAULT 0,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "error_code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "started_at" TIMESTAMP(3),

    CONSTRAINT "run_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "run_jobs_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "run_jobs_workspace_id_job_key_key" ON "run_jobs"("workspace_id", "job_key");

CREATE INDEX IF NOT EXISTS "run_jobs_workspace_id_connection_id_state_idx" ON "run_jobs"("workspace_id", "connection_id", "state");
