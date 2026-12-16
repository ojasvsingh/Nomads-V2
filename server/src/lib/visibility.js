// Who can see what. The single source of truth for the visibility rule:
//
//   A memory is visible to other users only if the memory is public AND,
//   when it belongs to a trip, that trip is public too.
//
// The owner can always see their own memories; this rule is only about
// everyone else. Nothing serves other users' data yet. Use these when
// that's added, so the rule is never written out twice.

// For a memory already loaded, with its trip ({ isPublic }) when it has one.
// Missing trip data counts as private, so it fails closed.
function isMemoryVisibleToOthers(memory, trip = memory?.trip) {
  if (!memory || memory.isPublic !== true) return false
  if (memory.tripId == null) return true
  return trip?.isPublic === true
}

// The same rule as a Prisma `where` filter on Memory, for queries.
const memoryVisibleToOthersWhere = Object.freeze({
  isPublic: true,
  OR: [{ tripId: null }, { trip: { isPublic: true } }]
})

module.exports = { isMemoryVisibleToOthers, memoryVisibleToOthersWhere }
