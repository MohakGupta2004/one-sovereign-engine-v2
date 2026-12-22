-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DocumentType" ADD VALUE 'MORTGAGE_STATEMENT' BEFORE 'CONSENT';
ALTER TYPE "DocumentType" ADD VALUE 'RENT_SCHEDULE' BEFORE 'CONSENT';
ALTER TYPE "DocumentType" ADD VALUE 'CONSTRUCTION_BUDGET' BEFORE 'CONSENT';
ALTER TYPE "DocumentType" ADD VALUE 'BUILDER_BIO' BEFORE 'CONSENT';

-- AlterTable
ALTER TABLE "application" ADD COLUMN     "total_assets" DECIMAL(14,2),
ADD COLUMN     "total_liabilities" DECIMAL(14,2);

-- AlterTable
ALTER TABLE "case" ADD COLUMN     "assignment_fee" DECIMAL(14,2),
ADD COLUMN     "builder_projects" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "company_name" TEXT,
ADD COLUMN     "construction_budget" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "construction_cost" DECIMAL(14,2),
ADD COLUMN     "construction_timeline" TEXT,
ADD COLUMN     "cost_ltv" DECIMAL(5,2),
ADD COLUMN     "equity_in_place" DECIMAL(14,2),
ADD COLUMN     "exit_strategy" TEXT,
ADD COLUMN     "is_construction" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "land_ltv" DECIMAL(5,2),
ADD COLUMN     "mortgage_type" TEXT,
ADD COLUMN     "purpose" TEXT,
ADD COLUMN     "subject_removal_date" TIMESTAMP(3),
ADD COLUMN     "target_ltv" DECIMAL(5,2),
ADD COLUMN     "use_of_funds" TEXT;

-- AlterTable
ALTER TABLE "property" ADD COLUMN     "appraiser" TEXT,
ADD COLUMN     "as_completed_includes_gst" BOOLEAN,
ADD COLUMN     "as_completed_value" DECIMAL(14,2),
ADD COLUMN     "bathrooms" DECIMAL(4,1),
ADD COLUMN     "bedrooms" INTEGER,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "existing_mortgages" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "land_value" DECIMAL(14,2),
ADD COLUMN     "living_space" DECIMAL(12,2),
ADD COLUMN     "lot_size" DECIMAL(12,2),
ADD COLUMN     "monthly_rent" DECIMAL(14,2),
ADD COLUMN     "tenant" TEXT,
ADD COLUMN     "year_built" INTEGER;
