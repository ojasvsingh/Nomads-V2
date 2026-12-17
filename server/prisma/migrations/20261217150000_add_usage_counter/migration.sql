-- Adds the UsageCounter table for usage limits. Only adds a new table and
-- its index; no existing table or row is touched.

-- CreateTable
CREATE TABLE "UsageCounter" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UsageCounter_pkey" PRIMARY KEY ("key","windowStart")
);

-- CreateIndex
CREATE INDEX "UsageCounter_expiresAt_idx" ON "UsageCounter"("expiresAt");
