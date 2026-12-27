-- AlterTable
ALTER TABLE "document" ADD COLUMN     "custom_request_id" UUID;

-- CreateTable
CREATE TABLE "custom_document_request" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "custom_document_request_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "custom_document_request_case_id_idx" ON "custom_document_request"("case_id");

-- AddForeignKey
ALTER TABLE "document" ADD CONSTRAINT "document_custom_request_id_fkey" FOREIGN KEY ("custom_request_id") REFERENCES "custom_document_request"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_document_request" ADD CONSTRAINT "custom_document_request_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE CASCADE ON UPDATE CASCADE;
