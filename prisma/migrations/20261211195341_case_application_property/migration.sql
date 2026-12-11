/*
  Warnings:

  - You are about to drop the `User` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropTable
DROP TABLE "User";

-- CreateTable
CREATE TABLE "case" (
    "case_id" SERIAL NOT NULL,
    "case_name" TEXT NOT NULL,
    "no_of_applicant" INTEGER NOT NULL,
    "completion_date" TIMESTAMP(3),
    "purchase_price" DECIMAL(12,2),
    "deposite_given" DECIMAL(12,2),
    "service_cost" DECIMAL(12,2),
    "requested_loan_amount" DECIMAL(12,2),

    CONSTRAINT "case_pkey" PRIMARY KEY ("case_id")
);

-- CreateTable
CREATE TABLE "application" (
    "application_id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "net_worth" DECIMAL(14,2),
    "credit_score" INTEGER,
    "annual_income" DECIMAL(14,2),
    "case_id" INTEGER NOT NULL,

    CONSTRAINT "application_pkey" PRIMARY KEY ("application_id")
);

-- CreateTable
CREATE TABLE "property" (
    "property_id" SERIAL NOT NULL,
    "proposed_address" TEXT NOT NULL,
    "legal_address" TEXT,
    "case_id" INTEGER NOT NULL,

    CONSTRAINT "property_pkey" PRIMARY KEY ("property_id")
);

-- AddForeignKey
ALTER TABLE "application" ADD CONSTRAINT "application_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property" ADD CONSTRAINT "property_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE RESTRICT ON UPDATE CASCADE;
