/*
  Warnings:

  - You are about to drop the column `deposite_given` on the `case` table. All the data in the column will be lost.
  - You are about to drop the column `purchase_price` on the `case` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "case" DROP COLUMN "deposite_given",
DROP COLUMN "purchase_price";

-- AlterTable
ALTER TABLE "property" ADD COLUMN     "deposite_given" DECIMAL(12,2),
ADD COLUMN     "purchase_price" DECIMAL(12,2);
