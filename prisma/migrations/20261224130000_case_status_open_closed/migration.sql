-- Case status said where a case came from (NEW, OLD, PROCESSING), not whether it is done.
-- It is now OPEN (still being worked on) or CLOSED. Every existing case starts OPEN.
ALTER TYPE "CaseStatus" RENAME TO "CaseStatus_old";
CREATE TYPE "CaseStatus" AS ENUM ('OPEN', 'CLOSED');

ALTER TABLE "case" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "case" ALTER COLUMN "status" TYPE "CaseStatus" USING ('OPEN'::"CaseStatus");
ALTER TABLE "case" ALTER COLUMN "status" SET DEFAULT 'OPEN';

DROP TYPE "CaseStatus_old";
