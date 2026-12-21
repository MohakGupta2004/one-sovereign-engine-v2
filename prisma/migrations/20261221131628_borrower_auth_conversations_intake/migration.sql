-- CreateEnum
CREATE TYPE "CaseStatus" AS ENUM ('NEW', 'OLD', 'PROCESSING');

-- CreateEnum
CREATE TYPE "IntakeDecision" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "case" ADD COLUMN     "borrower_id" UUID,
ADD COLUMN     "status" "CaseStatus" NOT NULL DEFAULT 'OLD';

-- CreateTable
CREATE TABLE "broker" (
    "broker_id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "broker_pkey" PRIMARY KEY ("broker_id")
);

-- CreateTable
CREATE TABLE "borrower" (
    "borrower_id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "borrower_pkey" PRIMARY KEY ("borrower_id")
);

-- CreateTable
CREATE TABLE "conversation" (
    "conversation_id" TEXT NOT NULL,
    "borrower_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "messages" JSONB NOT NULL DEFAULT '[]',
    "lead" JSONB,
    "case_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversation_pkey" PRIMARY KEY ("conversation_id")
);

-- CreateTable
CREATE TABLE "case_intake" (
    "case_id" UUID NOT NULL,
    "borrower_id" UUID NOT NULL,
    "situation" TEXT,
    "referral_source" TEXT,
    "transaction_type" TEXT,
    "property_city" TEXT,
    "property_province" TEXT,
    "property_type" TEXT,
    "property_value" DECIMAL(14,2),
    "valuation_source" TEXT,
    "down_payment" DECIMAL(14,2),
    "has_purchase_contract" BOOLEAN,
    "subject_removal_date" TEXT,
    "looking_duration" TEXT,
    "mortgages" JSONB,
    "refinance_reason" TEXT,
    "payments_up_to_date" BOOLEAN,
    "spoke_to_bank_or_broker" BOOLEAN,
    "bank_feedback" TEXT,
    "can_add_funds" BOOLEAN,
    "additional_funds" DECIMAL(14,2),
    "additional_funds_source" TEXT,
    "has_other_properties" BOOLEAN,
    "other_properties" JSONB,
    "full_name" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "notes" TEXT,
    "outcome" TEXT,
    "outcome_reason" TEXT,
    "decision" "IntakeDecision" NOT NULL DEFAULT 'PENDING',
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "case_intake_pkey" PRIMARY KEY ("case_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "broker_username_key" ON "broker"("username");

-- CreateIndex
CREATE UNIQUE INDEX "borrower_username_key" ON "borrower"("username");

-- CreateIndex
CREATE UNIQUE INDEX "borrower_email_key" ON "borrower"("email");

-- CreateIndex
CREATE UNIQUE INDEX "borrower_phone_key" ON "borrower"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "conversation_case_id_key" ON "conversation"("case_id");

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_borrower_id_fkey" FOREIGN KEY ("borrower_id") REFERENCES "borrower"("borrower_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_borrower_id_fkey" FOREIGN KEY ("borrower_id") REFERENCES "borrower"("borrower_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_intake" ADD CONSTRAINT "case_intake_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_intake" ADD CONSTRAINT "case_intake_borrower_id_fkey" FOREIGN KEY ("borrower_id") REFERENCES "borrower"("borrower_id") ON DELETE CASCADE ON UPDATE CASCADE;
