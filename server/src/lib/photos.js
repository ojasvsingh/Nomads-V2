// Converts photo fields between what the API exposes (full URLs) and what
// the database stores (filenames). See storage.js for the actual mapping.

const { toUrl, toFilename } = require('./storage')

// Incoming: undefined means "not provided" and must stay undefined so
// partial updates don't overwrite the field.
const photosToFilenames = (photos) =>
  Array.isArray(photos) ? photos.map(toFilename) : photos

const coverToFilename = (coverPhoto) =>
  coverPhoto === undefined ? undefined : toFilename(coverPhoto)

// Outgoing.
function memoryResponse(memory) {
  if (!memory) return memory
  return { ...memory, photos: (memory.photos || []).map(toUrl) }
}

function tripResponse(trip) {
  if (!trip) return trip
  const out = { ...trip, coverPhoto: toUrl(trip.coverPhoto) }
  if (Array.isArray(trip.memories)) out.memories = trip.memories.map(memoryResponse)
  return out
}

module.exports = { photosToFilenames, coverToFilename, memoryResponse, tripResponse }
