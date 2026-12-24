-- A chatbot request no longer makes a case: the case is made only when a broker approves it.
-- So a request gets its own id, and keeps its conversation and the name its case will get.

-- New columns, filled from what is there. Existing requests keep the id they had.
ALTER TABLE "case_intake"
ADD COLUMN "intake_id" UUID,
ADD COLUMN "case_name" TEXT,
ADD COLUMN "conversation_id" TEXT;

UPDATE "case_intake" SET "intake_id" = "case_id";

UPDATE "case_intake" AS i SET "case_name" = c."case_name"
FROM "case" AS c WHERE c."case_id" = i."case_id";

UPDATE "case_intake" AS i SET "conversation_id" = c."conversation_id"
FROM "conversation" AS c WHERE c."case_id" = i."case_id";

ALTER TABLE "case_intake" DROP CONSTRAINT "case_intake_pkey",
ALTER COLUMN "intake_id" SET NOT NULL,
ALTER COLUMN "case_name" SET NOT NULL,
ALTER COLUMN "case_id" DROP NOT NULL,
ADD CONSTRAINT "case_intake_pkey" PRIMARY KEY ("intake_id");

-- Only an approved request has a case. The cases made earlier for pending and rejected requests
-- are unlinked, not deleted (a broker may have worked on one): delete them from the case page.
UPDATE "case_intake" SET "case_id" = NULL WHERE "decision" <> 'APPROVED';

-- A conversation is linked to its request now, not to a case.
ALTER TABLE "conversation" DROP CONSTRAINT "conversation_case_id_fkey";
DROP INDEX "conversation_case_id_key";
ALTER TABLE "conversation" DROP COLUMN "case_id";

-- CreateIndex
CREATE UNIQUE INDEX "case_intake_conversation_id_key" ON "case_intake"("conversation_id");

-- CreateIndex
CREATE UNIQUE INDEX "case_intake_case_id_key" ON "case_intake"("case_id");

-- AddForeignKey
ALTER TABLE "case_intake" ADD CONSTRAINT "case_intake_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversation"("conversation_id") ON DELETE SET NULL ON UPDATE CASCADE;
