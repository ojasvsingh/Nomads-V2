-- Adds Trip.planNotes (a markdown itinerary). Only adds one optional column;
-- no existing row or column is changed.

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN "planNotes" TEXT;
