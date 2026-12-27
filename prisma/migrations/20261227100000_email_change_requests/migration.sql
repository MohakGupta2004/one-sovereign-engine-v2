-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'EMAIL_CHANGE_REQUESTED';

-- AlterTable
ALTER TABLE "borrower" ADD COLUMN     "notification_email" TEXT;

-- AlterTable
ALTER TABLE "notification" ALTER COLUMN "case_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "email_change_request" (
    "email_change_id" UUID NOT NULL,
    "borrower_id" UUID NOT NULL,
    "old_email" TEXT NOT NULL,
    "new_email" TEXT NOT NULL,
    "decision" "IntakeDecision" NOT NULL DEFAULT 'PENDING',
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_change_request_pkey" PRIMARY KEY ("email_change_id")
);

-- CreateIndex
CREATE INDEX "email_change_request_borrower_id_idx" ON "email_change_request"("borrower_id");

-- AddForeignKey
ALTER TABLE "email_change_request" ADD CONSTRAINT "email_change_request_borrower_id_fkey" FOREIGN KEY ("borrower_id") REFERENCES "borrower"("borrower_id") ON DELETE CASCADE ON UPDATE CASCADE;

