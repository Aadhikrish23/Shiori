-- Tag suggestions become the account's own. The old rows were shared by everyone and say nothing about who typed them,
-- so they are removed (they are only suggestions; labels and their tags are untouched).
DELETE FROM "tag_counts";
DELETE FROM "tag_library";

-- DropIndex
DROP INDEX "tag_library_keyword_key";

-- AlterTable
ALTER TABLE "tag_library" ADD COLUMN "workspace_id" UUID NOT NULL, ADD COLUMN "account_id" UUID NOT NULL;
ALTER TABLE "tag_counts" ADD COLUMN "workspace_id" UUID NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "tag_library_account_id_keyword_key" ON "tag_library"("account_id", "keyword");
CREATE INDEX "tag_library_workspace_id_account_id_idx" ON "tag_library"("workspace_id", "account_id");
CREATE INDEX "tag_counts_workspace_id_idx" ON "tag_counts"("workspace_id");

-- AddForeignKey
ALTER TABLE "tag_library" ADD CONSTRAINT "tag_library_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
