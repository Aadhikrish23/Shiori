-- CreateEnum
CREATE TYPE "Plan" AS ENUM ('free', 'premium');

-- CreateEnum
CREATE TYPE "ScheduleType" AS ENUM ('interval', 'daily');

-- CreateEnum
CREATE TYPE "RunningType" AS ENUM ('cron', 'manual', 'bulk');

-- CreateEnum
CREATE TYPE "EmailType" AS ENUM ('primary', 'update', 'alert', 'promotion');

-- CreateEnum
CREATE TYPE "EmailAction" AS ENUM ('needs_action', 'waiting', 'info', 'noise');

-- CreateTable
CREATE TABLE "profiles" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "email" TEXT NOT NULL,
    "accessToken" TEXT NOT NULL,
    "refreshToken" TEXT NOT NULL,
    "currentJobId" TEXT,
    "plan" "Plan" NOT NULL DEFAULT 'free',
    "scheduleEnabled" BOOLEAN NOT NULL DEFAULT false,
    "scheduleType" "ScheduleType" NOT NULL DEFAULT 'interval',
    "intervalMinutes" INTEGER NOT NULL DEFAULT 5,
    "dailyInterval" INTEGER NOT NULL DEFAULT 1,
    "dailyTime" TEXT NOT NULL DEFAULT '09:00',
    "lastScheduledRunAt" TIMESTAMP(3),
    "lastManualRunAt" TIMESTAMP(3),
    "lastProcessedAt" TIMESTAMP(3),
    "lastProcessedCount" INTEGER NOT NULL DEFAULT 0,
    "isRunning" BOOLEAN NOT NULL DEFAULT false,
    "runningType" "RunningType",

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_emails" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "userId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "subject" TEXT,
    "from" TEXT,
    "snippet" TEXT,
    "category" TEXT,
    "type" "EmailType" NOT NULL DEFAULT 'primary',
    "action" "EmailAction" NOT NULL DEFAULT 'info',
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.7,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "isImportant" BOOLEAN NOT NULL DEFAULT false,
    "originalLabels" TEXT[],
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_emails_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "labels" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tags" TEXT[],
    "description" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "labels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tag_library" (
    "id" TEXT NOT NULL,
    "keyword" TEXT NOT NULL,
    "usageCount" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tag_library_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tag_counts" (
    "id" TEXT NOT NULL,
    "libraryId" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "tag_counts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "profiles_email_key" ON "profiles"("email");

-- CreateIndex
CREATE INDEX "profiles_scheduleEnabled_idx" ON "profiles"("scheduleEnabled");

-- CreateIndex
CREATE INDEX "processed_emails_userId_action_idx" ON "processed_emails"("userId", "action");

-- CreateIndex
CREATE INDEX "processed_emails_userId_type_idx" ON "processed_emails"("userId", "type");

-- CreateIndex
CREATE INDEX "processed_emails_userId_processedAt_idx" ON "processed_emails"("userId", "processedAt");

-- CreateIndex
CREATE INDEX "processed_emails_userId_isArchived_isImportant_idx" ON "processed_emails"("userId", "isArchived", "isImportant");

-- CreateIndex
CREATE UNIQUE INDEX "processed_emails_userId_messageId_key" ON "processed_emails"("userId", "messageId");

-- CreateIndex
CREATE UNIQUE INDEX "labels_userId_name_key" ON "labels"("userId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "tag_library_keyword_key" ON "tag_library"("keyword");

-- CreateIndex
CREATE UNIQUE INDEX "tag_counts_libraryId_tag_key" ON "tag_counts"("libraryId", "tag");

-- AddForeignKey
ALTER TABLE "processed_emails" ADD CONSTRAINT "processed_emails_userId_fkey" FOREIGN KEY ("userId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "labels" ADD CONSTRAINT "labels_userId_fkey" FOREIGN KEY ("userId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tag_counts" ADD CONSTRAINT "tag_counts_libraryId_fkey" FOREIGN KEY ("libraryId") REFERENCES "tag_library"("id") ON DELETE CASCADE ON UPDATE CASCADE;
