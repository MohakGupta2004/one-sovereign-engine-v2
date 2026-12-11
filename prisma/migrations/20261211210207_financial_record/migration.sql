/*
  Warnings:

  - You are about to drop the column `net_worth` on the `application` table. All the data in the column will be lost.

*/
-- CreateEnum
CREATE TYPE "NetWorthType" AS ENUM ('INDIVIDUAL', 'COMBINED');

-- AlterTable
ALTER TABLE "application" DROP COLUMN "net_worth";

-- CreateTable
CREATE TABLE "financial_record" (
    "financial_record_id" UUID NOT NULL,
    "net_worth_type" "NetWorthType" NOT NULL DEFAULT 'INDIVIDUAL',
    "net_worth" DECIMAL(14,2),
    "application_id" UUID NOT NULL,

    CONSTRAINT "financial_record_pkey" PRIMARY KEY ("financial_record_id")
);

-- CreateTable
CREATE TABLE "applicant_mapping" (
    "primary_applicant_id" UUID NOT NULL,
    "secondary_applicant_id" UUID NOT NULL,

    CONSTRAINT "applicant_mapping_pkey" PRIMARY KEY ("primary_applicant_id","secondary_applicant_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "financial_record_application_id_key" ON "financial_record"("application_id");

-- AddForeignKey
ALTER TABLE "financial_record" ADD CONSTRAINT "financial_record_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "application"("application_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applicant_mapping" ADD CONSTRAINT "applicant_mapping_primary_applicant_id_fkey" FOREIGN KEY ("primary_applicant_id") REFERENCES "application"("application_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applicant_mapping" ADD CONSTRAINT "applicant_mapping_secondary_applicant_id_fkey" FOREIGN KEY ("secondary_applicant_id") REFERENCES "application"("application_id") ON DELETE CASCADE ON UPDATE CASCADE;
