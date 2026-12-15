-- CreateEnum
CREATE TYPE "DealType" AS ENUM ('LAND', 'HOUSE');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('PURCHASE', 'REFINANCE');

-- CreateEnum
CREATE TYPE "PurchaseType" AS ENUM ('INDIVIDUAL', 'ASSIGNMENT');

-- CreateEnum
CREATE TYPE "AssignmentRole" AS ENUM ('ASSIGNOR', 'ASSIGNEE');

-- AlterTable
ALTER TABLE "case" ADD COLUMN     "deal_type" "DealType" NOT NULL DEFAULT 'LAND',
ADD COLUMN     "transaction_type" "TransactionType" NOT NULL DEFAULT 'PURCHASE',
ADD COLUMN     "purchase_type" "PurchaseType" NOT NULL DEFAULT 'INDIVIDUAL';

-- AlterTable
ALTER TABLE "application" ADD COLUMN     "assignment_role" "AssignmentRole";

-- AlterTable
ALTER TABLE "property" ADD COLUMN     "appraised_value" DECIMAL(12,2);
