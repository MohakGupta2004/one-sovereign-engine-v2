-- AlterTable
ALTER TABLE "consent_record" ADD COLUMN     "email_code_id" UUID,
ADD COLUMN     "email_code_message_id" TEXT,
ADD COLUMN     "email_code_sent_at" TIMESTAMP(3),
ADD COLUMN     "email_code_sent_to" TEXT;

-- CreateTable
CREATE TABLE "consent_code" (
    "code_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "borrower_id" UUID NOT NULL,
    "sent_to" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "used_at" TIMESTAMP(3),

    CONSTRAINT "consent_code_pkey" PRIMARY KEY ("code_id")
);

-- CreateTable
CREATE TABLE "consent_delivery" (
    "delivery_id" UUID NOT NULL,
    "consent_id" UUID NOT NULL,
    "sent_to" TEXT NOT NULL,
    "message_id" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_delivery_pkey" PRIMARY KEY ("delivery_id")
);

-- CreateIndex
CREATE INDEX "consent_code_borrower_id_case_id_sent_at_idx" ON "consent_code"("borrower_id", "case_id", "sent_at");

-- CreateIndex
CREATE INDEX "consent_delivery_consent_id_idx" ON "consent_delivery"("consent_id");

-- AddForeignKey
ALTER TABLE "consent_delivery" ADD CONSTRAINT "consent_delivery_consent_id_fkey" FOREIGN KEY ("consent_id") REFERENCES "consent_record"("consent_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A delivery is evidence that the borrower was sent their copy: rows can be added, never changed
-- or removed.
CREATE FUNCTION consent_delivery_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'consent_delivery rows cannot be changed or deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER consent_delivery_guard
  BEFORE UPDATE OR DELETE ON "consent_delivery"
  FOR EACH ROW EXECUTE FUNCTION consent_delivery_guard();
