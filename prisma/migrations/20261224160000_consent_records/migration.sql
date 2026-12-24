-- CreateEnum
CREATE TYPE "SignatureMethod" AS ENUM ('DRAWN', 'TYPED');

-- CreateTable
CREATE TABLE "consent_record" (
    "consent_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "borrower_id" UUID NOT NULL,
    "document_id" UUID,
    "case_name" TEXT NOT NULL,
    "form_version" TEXT NOT NULL,
    "form_text" JSONB NOT NULL,
    "form_sha256" TEXT NOT NULL,
    "accepted_statements" TEXT[],
    "signer_name" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_email" TEXT NOT NULL,
    "account_phone" TEXT NOT NULL,
    "signature_method" "SignatureMethod" NOT NULL,
    "signature_png" BYTEA NOT NULL,
    "signature_sha256" TEXT NOT NULL,
    "signed_at" TIMESTAMP(3) NOT NULL,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "time_zone" TEXT,
    "record_sha256" TEXT NOT NULL,
    "pdf_object_id" TEXT NOT NULL,
    "pdf_sha256" TEXT NOT NULL,
    "seal" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_record_pkey" PRIMARY KEY ("consent_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "consent_record_document_id_key" ON "consent_record"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "consent_record_pdf_object_id_key" ON "consent_record"("pdf_object_id");

-- CreateIndex
CREATE INDEX "consent_record_case_id_idx" ON "consent_record"("case_id");

-- AddForeignKey
ALTER TABLE "consent_record" ADD CONSTRAINT "consent_record_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "document"("document_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A signed consent is evidence, so the database itself keeps it as written: no row can be deleted,
-- and the one change allowed is document_id turning null when that document is deleted. Anyone who
-- really must change a record has to drop this trigger first, on purpose.
CREATE FUNCTION consent_record_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'consent_record rows cannot be deleted';
  END IF;
  IF (to_jsonb(NEW) - 'document_id') IS DISTINCT FROM (to_jsonb(OLD) - 'document_id')
     OR (NEW.document_id IS DISTINCT FROM OLD.document_id AND NEW.document_id IS NOT NULL) THEN
    RAISE EXCEPTION 'consent_record rows cannot be changed';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER consent_record_guard
BEFORE UPDATE OR DELETE ON "consent_record"
FOR EACH ROW EXECUTE FUNCTION consent_record_guard();
