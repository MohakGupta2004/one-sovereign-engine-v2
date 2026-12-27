-- CreateEnum
CREATE TYPE "PictureSource" AS ENUM ('APPRAISAL', 'BROKER');

-- CreateTable
CREATE TABLE "summary_picture" (
    "picture_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "object_id" TEXT NOT NULL,
    "source" "PictureSource" NOT NULL,
    "caption" TEXT,
    "position" INTEGER,
    "content_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "summary_picture_pkey" PRIMARY KEY ("picture_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "summary_picture_object_id_key" ON "summary_picture"("object_id");

-- CreateIndex
CREATE INDEX "summary_picture_case_id_idx" ON "summary_picture"("case_id");

-- AddForeignKey
ALTER TABLE "summary_picture" ADD CONSTRAINT "summary_picture_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE CASCADE ON UPDATE CASCADE;
