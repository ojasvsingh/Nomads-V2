-- Adds optional place and time fields to Memory. Only adds nullable columns;
-- existing rows are untouched.

-- AlterTable
ALTER TABLE "Memory" ADD COLUMN     "city" TEXT,
ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION,
ADD COLUMN     "startTime" TEXT;
