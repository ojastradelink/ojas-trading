-- CreateEnum
CREATE TYPE "EmailKind" AS ENUM ('CONTRACT_NOTE', 'REPLY', 'COMPOSE', 'REMINDER');

-- CreateEnum
CREATE TYPE "ReminderKind" AS ENUM ('FOLLOW_UP', 'DEAL_PAYMENT', 'LIFTING', 'DEGUM_PAYMENT');

-- CreateEnum
CREATE TYPE "ReminderStatus" AS ENUM ('ACTIVE', 'STOPPED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ReminderStopReason" AS ENUM ('REPLIED', 'CLEARED', 'MANUAL', 'DEAL_REMOVED', 'MAX_REACHED');

-- CreateTable
CREATE TABLE "email_logs" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" "EmailKind" NOT NULL,
    "dealId" TEXT,
    "reminderId" TEXT,
    "messageId" TEXT,
    "inReplyTo" TEXT,
    "subject" TEXT NOT NULL,
    "to" TEXT[],
    "cc" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "body" TEXT,
    "sentById" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mail_reminders" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" "ReminderKind" NOT NULL,
    "dealId" TEXT,
    "status" "ReminderStatus" NOT NULL DEFAULT 'ACTIVE',
    "stopReason" "ReminderStopReason",
    "stopNote" TEXT,
    "stoppedAt" TIMESTAMP(3),
    "stoppedById" TEXT,
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "to" TEXT[],
    "cc" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "subject" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "threadMessageId" TEXT,
    "threadReferences" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "threadStartedAt" TIMESTAMP(3),
    "sourceFolder" TEXT,
    "sourceUid" INTEGER,
    "deadline" TIMESTAMP(3),
    "intervalDays" INTEGER NOT NULL DEFAULT 2,
    "maxCount" INTEGER NOT NULL DEFAULT 3,
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "nextDueAt" TIMESTAMP(3) NOT NULL,
    "lastSentAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "replyFrom" TEXT,
    "replySubject" TEXT,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mail_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "email_logs_companyId_sentAt_idx" ON "email_logs"("companyId", "sentAt");

-- CreateIndex
CREATE INDEX "email_logs_companyId_dealId_idx" ON "email_logs"("companyId", "dealId");

-- CreateIndex
CREATE INDEX "email_logs_reminderId_idx" ON "email_logs"("reminderId");

-- CreateIndex
CREATE INDEX "mail_reminders_companyId_status_nextDueAt_idx" ON "mail_reminders"("companyId", "status", "nextDueAt");

-- CreateIndex
CREATE INDEX "mail_reminders_companyId_dealId_idx" ON "mail_reminders"("companyId", "dealId");

-- AddForeignKey
ALTER TABLE "email_logs" ADD CONSTRAINT "email_logs_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_logs" ADD CONSTRAINT "email_logs_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "deals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_logs" ADD CONSTRAINT "email_logs_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "mail_reminders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_reminders" ADD CONSTRAINT "mail_reminders_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_reminders" ADD CONSTRAINT "mail_reminders_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "deals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

