-- CreateEnum
CREATE TYPE "DocumentType" AS ENUM ('APPLICATION', 'CREDIT_BUREAU', 'ANNUAL_INCOME', 'NET_WORTH', 'APPRAISAL', 'PURCHASE_CONTRACT', 'CONSENT', 'OTHER');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('PENDING', 'UPLOADED');

-- CreateEnum
CREATE TYPE "UploadedBy" AS ENUM ('BORROWER', 'BROKER');

-- CreateEnum
CREATE TYPE "StepStatus" AS ENUM ('RUNNING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('CONSENT_UPLOADED', 'DOCUMENT_UPLOADED', 'REQUIRED_DOCUMENTS_READY', 'PIPELINE_FINISHED');

-- CreateTable
CREATE TABLE "document" (
    "document_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "type" "DocumentType" NOT NULL,
    "object_id" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "uploaded_by" "UploadedBy" NOT NULL,
    "status" "DocumentStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uploaded_at" TIMESTAMP(3),

    CONSTRAINT "document_pkey" PRIMARY KEY ("document_id")
);

-- CreateTable
CREATE TABLE "document_request" (
    "case_id" UUID NOT NULL,
    "type" "DocumentType" NOT NULL,
    "required" BOOLEAN NOT NULL,

    CONSTRAINT "document_request_pkey" PRIMARY KEY ("case_id","type")
);

-- CreateTable
CREATE TABLE "pipeline_step" (
    "case_id" UUID NOT NULL,
    "type" "DocumentType" NOT NULL,
    "status" "StepStatus" NOT NULL,
    "error" TEXT,
    "document_ids" TEXT[],
    "started_at" TIMESTAMP(3) NOT NULL,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "pipeline_step_pkey" PRIMARY KEY ("case_id","type")
);

-- CreateTable
CREATE TABLE "notification" (
    "notification_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "message" TEXT NOT NULL,
    "read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_pkey" PRIMARY KEY ("notification_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_object_id_key" ON "document"("object_id");

-- CreateIndex
CREATE INDEX "document_case_id_idx" ON "document"("case_id");

-- CreateIndex
CREATE INDEX "notification_created_at_idx" ON "notification"("created_at");

-- AddForeignKey
ALTER TABLE "document" ADD CONSTRAINT "document_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_request" ADD CONSTRAINT "document_request_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pipeline_step" ADD CONSTRAINT "pipeline_step_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE CASCADE ON UPDATE CASCADE;
