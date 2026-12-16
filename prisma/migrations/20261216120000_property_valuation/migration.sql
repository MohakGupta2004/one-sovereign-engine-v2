-- Rename appraised_value to valuation and store it as text, "TBC" when unknown.
ALTER TABLE "property" RENAME COLUMN "appraised_value" TO "valuation";
ALTER TABLE "property" ALTER COLUMN "valuation" SET DATA TYPE TEXT USING trim_scale("valuation")::text;
UPDATE "property" SET "valuation" = 'TBC' WHERE "valuation" IS NULL;
ALTER TABLE "property" ALTER COLUMN "valuation" SET DEFAULT 'TBC';
ALTER TABLE "property" ALTER COLUMN "valuation" SET NOT NULL;
