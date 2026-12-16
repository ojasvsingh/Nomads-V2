-- Adds a public/private setting to trips. Only adds a column; existing trips
-- become private (the default), and memories are untouched.

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "isPublic" BOOLEAN NOT NULL DEFAULT false;
