// Converts photo fields between what the API exposes (presigned links) and
// what the database stores (filenames). See storage.js for the mapping.

const { toUrl, toFilename, isPresignedUrl } = require('./storage')

// Thrown for photo values that can't be stored; controllers answer 400.
class PhotoValueError extends Error {
  constructor(message) {
    super(message)
    this.status = 400
  }
}

// A presigned link must never reach the database. Ours become filenames;
// a signed link to any other bucket is rejected.
function storable(value) {
  const name = toFilename(value)
  if (isPresignedUrl(name)) throw new PhotoValueError('Photo links must come from this app\'s uploads.')
  return name
}

// Incoming: undefined means "not provided" and must stay undefined so
// partial updates don't overwrite the field.
const photosToFilenames = (photos) =>
  Array.isArray(photos) ? photos.map(storable) : photos

const coverToFilename = (coverPhoto) =>
  coverPhoto === undefined ? undefined : storable(coverPhoto)

// Outgoing.
async function memoryResponse(memory) {
  if (!memory) return memory
  return { ...memory, photos: await Promise.all((memory.photos || []).map(toUrl)) }
}

async function tripResponse(trip) {
  if (!trip) return trip
  const out = { ...trip, coverPhoto: await toUrl(trip.coverPhoto) }
  if (Array.isArray(trip.memories)) out.memories = await Promise.all(trip.memories.map(memoryResponse))
  return out
}

module.exports = { photosToFilenames, coverToFilename, memoryResponse, tripResponse }
