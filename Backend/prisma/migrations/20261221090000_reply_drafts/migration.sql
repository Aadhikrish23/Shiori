-- Reply suggestions (phase 3), additive: one row per (connection, message) that remembers which draft holds the
-- person's reply in their own mailbox. Ids and a link only: never the text of the email or of the draft.
-- A repeat save updates that draft instead of making a second one.

-- CreateTable
CREATE TABLE "reply_drafts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "provider_draft_id" TEXT NOT NULL,
    "open_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reply_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reply_drafts_workspace_id_connection_id_idx" ON "reply_drafts"("workspace_id", "connection_id");

-- CreateIndex
CREATE UNIQUE INDEX "reply_drafts_connection_id_external_id_key" ON "reply_drafts"("connection_id", "external_id");

-- AddForeignKey
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
