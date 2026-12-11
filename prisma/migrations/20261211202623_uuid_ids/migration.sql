/*
  Warnings:

  - The primary key for the `application` table will be changed. If it partially fails, the table could be left without primary key constraint.
  - The primary key for the `case` table will be changed. If it partially fails, the table could be left without primary key constraint.
  - The primary key for the `property` table will be changed. If it partially fails, the table could be left without primary key constraint.
  - Changed the type of `application_id` on the `application` table. No cast exists, the column would be dropped and recreated, which cannot be done if there is data, since the column is required.
  - Changed the type of `case_id` on the `application` table. No cast exists, the column would be dropped and recreated, which cannot be done if there is data, since the column is required.
  - Changed the type of `case_id` on the `case` table. No cast exists, the column would be dropped and recreated, which cannot be done if there is data, since the column is required.
  - Changed the type of `property_id` on the `property` table. No cast exists, the column would be dropped and recreated, which cannot be done if there is data, since the column is required.
  - Changed the type of `case_id` on the `property` table. No cast exists, the column would be dropped and recreated, which cannot be done if there is data, since the column is required.

*/
-- DropForeignKey
ALTER TABLE "application" DROP CONSTRAINT "application_case_id_fkey";

-- DropForeignKey
ALTER TABLE "property" DROP CONSTRAINT "property_case_id_fkey";

-- AlterTable
ALTER TABLE "application" DROP CONSTRAINT "application_pkey",
DROP COLUMN "application_id",
ADD COLUMN     "application_id" UUID NOT NULL,
DROP COLUMN "case_id",
ADD COLUMN     "case_id" UUID NOT NULL,
ADD CONSTRAINT "application_pkey" PRIMARY KEY ("application_id");

-- AlterTable
ALTER TABLE "case" DROP CONSTRAINT "case_pkey",
DROP COLUMN "case_id",
ADD COLUMN     "case_id" UUID NOT NULL,
ADD CONSTRAINT "case_pkey" PRIMARY KEY ("case_id");

-- AlterTable
ALTER TABLE "property" DROP CONSTRAINT "property_pkey",
DROP COLUMN "property_id",
ADD COLUMN     "property_id" UUID NOT NULL,
DROP COLUMN "case_id",
ADD COLUMN     "case_id" UUID NOT NULL,
ADD CONSTRAINT "property_pkey" PRIMARY KEY ("property_id");

-- AddForeignKey
ALTER TABLE "application" ADD CONSTRAINT "application_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property" ADD CONSTRAINT "property_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("case_id") ON DELETE RESTRICT ON UPDATE CASCADE;
