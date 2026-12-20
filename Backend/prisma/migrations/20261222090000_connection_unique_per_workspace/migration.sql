-- A mailbox is unique per workspace, not across the whole database: inside Hina one install holds many workspaces,
-- and the same Gmail address may be connected in each of them. Standalone Shiori keeps the old rule in the app:
-- `createGmail` looks the address up first, and with row-level security off that lookup sees every row.
-- Host rules: one transaction (no BEGIN/COMMIT, no CONCURRENTLY), unqualified names (search_path decides the schema).
-- Re-runnable: both statements are guarded.
DROP INDEX IF EXISTS "connections_provider_provider_account_id_key";
CREATE UNIQUE INDEX IF NOT EXISTS "connections_workspace_id_provider_provider_account_id_key" ON "connections"("workspace_id", "provider", "provider_account_id");
