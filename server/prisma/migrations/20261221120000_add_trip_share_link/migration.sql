-- Adds shareable links to trips. Only adds two nullable columns and a unique
-- index on the new one; existing trips start unshared (NULL).

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "shareToken" TEXT,
ADD COLUMN     "sharedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "Trip_shareToken_key" ON "Trip"("shareToken");
