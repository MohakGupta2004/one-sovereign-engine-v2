-- The broker can email the borrower the consent link, and send it again. Keep the last send
-- (when, and to which address) and how many were sent, so the request shows it after a reload.
ALTER TABLE "case_intake" ADD COLUMN "consent_emailed_at" TIMESTAMP(3),
ADD COLUMN "consent_emailed_to" TEXT,
ADD COLUMN "consent_email_count" INTEGER NOT NULL DEFAULT 0;
