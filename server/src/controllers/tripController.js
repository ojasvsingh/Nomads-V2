const prisma = require('../lib/prisma')
const { coverToFilename, tripResponse } = require('../lib/photos')
const { isUploadFilename } = require('../lib/storage')
const { placeFieldsError, placeData } = require('../lib/memoryPlace')
const { cleanPlanNotes } = require('../lib/tripPlan')
const { blockUnverified } = require('../lib/emailVerification')

// isPublic / makeMemoriesPublic are optional, but must be true or false when sent.
const optionalBoolError = (body, keys) => {
  const bad = keys.find((k) => body[k] !== undefined && typeof body[k] !== 'boolean')
  return bad ? `${bad} must be true or false` : null
}

// Memories in a trip: by date, then start time, then creation order.
// (Postgres puts a missing startTime after any set one on the same day.)
const TRIP_MEMORY_ORDER = [{ visitedAt: 'asc' }, { startTime: 'asc' }, { id: 'asc' }]
exports.TRIP_MEMORY_ORDER = TRIP_MEMORY_ORDER

//creates a new trip with name, countries and date range, saves it to db with user id from the middleware auth
exports.createTrip = async (req, res) => {
  const { name, countryCodes, startDate, endDate, coverPhoto, isPublic } = req.body
  const boolError = optionalBoolError(req.body, ['isPublic'])
  if (boolError) return res.status(400).json({ error: boolError })
  const notes = cleanPlanNotes(req.body.planNotes)
  if (notes.error) return res.status(400).json({ error: notes.error })
  if (!name || !Array.isArray(countryCodes) || countryCodes.length === 0 || !startDate || !endDate)
    return res.status(400).json({ error: 'Name, at least one country, start date and end date are required' })

  if (new Date(endDate) < new Date(startDate))
    return res.status(400).json({ error: 'End date cannot be before start date' })

  let coverName
  try {
    coverName = coverToFilename(coverPhoto)
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message })
  }

  try {
    if (isPublic === true && await blockUnverified(req, res, 'make trips public')) return
    const trip = await prisma.trip.create({
      data: {
        name,
        countryCodes,
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        coverPhoto: coverName || null,
        isPublic: isPublic === true,
        planNotes: notes.value ?? null,
        userId: req.user.id
      }
    })
    res.status(201).json(await tripResponse(trip))
  } catch (err) {
    res.status(500).json({ error: 'Server error' })
  }
}

const MAX_IMPORT_MEMORIES = 100
const MAX_IMPORT_PHOTOS = 100
const isBlank = (v) => typeof v !== 'string' || !v.trim()

// Checks one imported memory with the same rules as POST /api/memories,
// plus the import-only fields. Returns an error message or null.
function memoryImportError(m, i) {
  const label = `Memory ${i + 1}`
  if (!m || typeof m !== 'object') return `${label} is invalid`
  if (isBlank(m.title) || isBlank(m.country) || isBlank(m.countryCode) || !m.visitedAt)
    return `${label}: title, country, country code and date are required`
  if (isNaN(new Date(m.visitedAt)))
    return `${label}: invalid date`
  if (new Date(m.visitedAt) > new Date())
    return `${label}: visit date cannot be in the future`
  if (m.visitedAtEnd && new Date(m.visitedAtEnd) < new Date(m.visitedAt))
    return `${label}: end date cannot be before start date`
  if (m.description != null && typeof m.description !== 'string')
    return `${label}: description must be text`
  if (!Array.isArray(m.photos) || !m.photos.every(isUploadFilename))
    return `${label}: photos must be filenames returned by the upload endpoint`

  const placeError = placeFieldsError(m)
  return placeError ? `${label}: ${placeError}` : null
}

// Creates a trip with all its memories in one transaction: either everything
// is saved or nothing is. Memories are private unless the trip is public and
// makeMemoriesPublic is true. Photos must be plain filenames from
// POST /api/upload. The first photo becomes the cover.
exports.importTrip = async (req, res) => {
  const { name, countryCodes, startDate, endDate, memories, isPublic, makeMemoriesPublic } = req.body || {}
  const boolError = optionalBoolError(req.body || {}, ['isPublic', 'makeMemoriesPublic'])
  if (boolError) return res.status(400).json({ error: boolError })
  const tripPublic = isPublic === true
  const memoriesPublic = tripPublic && makeMemoriesPublic === true

  // Same rules as createTrip.
  if (!name || !Array.isArray(countryCodes) || countryCodes.length === 0 || !startDate || !endDate)
    return res.status(400).json({ error: 'Name, at least one country, start date and end date are required' })
  if (new Date(endDate) < new Date(startDate))
    return res.status(400).json({ error: 'End date cannot be before start date' })

  if (!Array.isArray(memories) || memories.length === 0)
    return res.status(400).json({ error: 'At least one memory is required' })
  if (memories.length > MAX_IMPORT_MEMORIES)
    return res.status(400).json({ error: `At most ${MAX_IMPORT_MEMORIES} memories per import` })
  for (let i = 0; i < memories.length; i++) {
    const error = memoryImportError(memories[i], i)
    if (error) return res.status(400).json({ error })
  }
  const allPhotos = memories.flatMap((m) => m.photos)
  if (allPhotos.length > MAX_IMPORT_PHOTOS)
    return res.status(400).json({ error: `At most ${MAX_IMPORT_PHOTOS} photos per import` })
  if (new Set(allPhotos).size !== allPhotos.length)
    return res.status(400).json({ error: 'The same photo appears more than once' })

  // Same order the trip page will show: date, then start time, then input order.
  const ordered = memories
    .map((m, i) => ({ m, i, day: new Date(m.visitedAt).getTime() }))
    .sort((a, b) => a.day - b.day || (a.m.startTime || '~').localeCompare(b.m.startTime || '~') || a.i - b.i)
    .map(({ m }) => m)
  const cover = ordered.find((m) => m.photos.length > 0)?.photos[0] || null

  try {
    if (tripPublic && await blockUnverified(req, res, 'make trips public')) return
    const result = await prisma.$transaction(async (tx) => {
      const trip = await tx.trip.create({
        data: {
          name,
          countryCodes,
          startDate: new Date(startDate),
          endDate: new Date(endDate),
          coverPhoto: cover,
          isPublic: tripPublic,
          userId: req.user.id
        }
      })

      const created = []
      for (const m of ordered) {
        created.push(await tx.memory.create({
          data: {
            title: m.title,
            description: m.description || null,
            country: m.country,
            countryCode: m.countryCode,
            visitedAt: new Date(m.visitedAt),
            visitedAtEnd: m.visitedAtEnd ? new Date(m.visitedAtEnd) : null,
            ...placeData(m),
            photos: m.photos,
            isPublic: memoriesPublic,
            userId: req.user.id,
            tripId: trip.id
          }
        }))
      }

      // Mark every country visited, once each.
      const countries = new Map(ordered.map((m) => [m.countryCode, m.country]))
      for (const [countryCode, countryName] of countries) {
        await tx.visitedCountry.upsert({
          where: { userId_countryCode: { userId: req.user.id, countryCode } },
          update: {},
          create: { countryCode, countryName, userId: req.user.id }
        })
      }

      return { ...trip, memories: created }
    }, { timeout: 20000 })

    res.status(201).json(await tripResponse(result))
  } catch (err) {
    console.error('Trip import failed:', err)
    res.status(500).json({ error: 'Could not save the trip. Nothing was saved.' })
  }
}

//gets all trips for a user, most recent trip date first
exports.getTrips = async (req, res) => {
  try {
    const trips = await prisma.trip.findMany({
      where: { userId: req.user.id },
      orderBy: { startDate: 'desc' },
      include: { _count: { select: { memories: true } } },
      omit: { planNotes: true } // can be long; the trip page loads it
    })
    res.json(await Promise.all(trips.map(tripResponse)))
  } catch (err) {
    res.status(500).json({ error: 'Server error' })
  }
}

//gets a single trip by id, with its memories in chronological order. makes sure the trip belongs to the user
exports.getTrip = async (req, res) => {
  try {
    const trip = await prisma.trip.findUnique({
      where: { id: parseInt(req.params.id) },
      include: { memories: { orderBy: TRIP_MEMORY_ORDER } }
    })
    if (!trip) return res.status(404).json({ error: 'Trip not found' })
    if (trip.userId !== req.user.id)
      return res.status(403).json({ error: 'Not authorized' })
    res.json(await tripResponse(trip))
  } catch (err) {
    res.status(500).json({ error: 'Server error' })
  }
}

//updates a trip based on the id of the trip and user
// makeMemoriesPublic: true also makes every private memory in the trip public,
// in the same transaction. It only applies when the trip ends up public.
// Making a trip private never changes its memories.
exports.updateTrip = async (req, res) => {
  const { name, countryCodes, startDate, endDate, coverPhoto, isPublic, makeMemoriesPublic } = req.body
  const boolError = optionalBoolError(req.body, ['isPublic', 'makeMemoriesPublic'])
  if (boolError) return res.status(400).json({ error: boolError })
  // planNotes: leave out to keep, null or "" to clear.
  const notes = cleanPlanNotes(req.body.planNotes)
  if (notes.error) return res.status(400).json({ error: notes.error })
  let coverName
  try {
    coverName = coverToFilename(coverPhoto)
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message })
  }

  try {
    const trip = await prisma.trip.findUnique({
      where: { id: parseInt(req.params.id) }
    })
    if (!trip) return res.status(404).json({ error: 'Trip not found' })
    if (trip.userId !== req.user.id)
      return res.status(403).json({ error: 'Not authorized' })

    if (countryCodes !== undefined && (!Array.isArray(countryCodes) || countryCodes.length === 0))
      return res.status(400).json({ error: 'At least one country is required' })

    const nextStart = startDate ? new Date(startDate) : trip.startDate
    const nextEnd = endDate ? new Date(endDate) : trip.endDate
    if (nextEnd < nextStart)
      return res.status(400).json({ error: 'End date cannot be before start date' })

    const nextPublic = isPublic === undefined ? trip.isPublic : isPublic
    // Making a private trip public, or its memories public, needs a confirmed email.
    const makingPublic = (nextPublic && !trip.isPublic) || (makeMemoriesPublic === true && nextPublic)
    if (makingPublic && await blockUnverified(req, res, 'make trips public')) return
    const updated = await prisma.$transaction(async (tx) => {
      const saved = await tx.trip.update({
        where: { id: trip.id },
        data: {
          name,
          countryCodes,
          startDate: startDate ? nextStart : undefined,
          endDate: endDate ? nextEnd : undefined,
          coverPhoto: coverName,
          isPublic,
          planNotes: notes.value
        }
      })
      let memoriesMadePublic = 0
      if (makeMemoriesPublic === true && nextPublic) {
        const result = await tx.memory.updateMany({
          where: { tripId: trip.id, userId: req.user.id, isPublic: false },
          data: { isPublic: true }
        })
        memoriesMadePublic = result.count
      }
      return { ...saved, memoriesMadePublic }
    })
    res.json(await tripResponse(updated))
  } catch (err) {
    res.status(500).json({ error: 'Server error' })
  }
}

//deletes a trip if the trip id and user id match. memories that belonged to it become standalone (tripId set to null)
exports.deleteTrip = async (req, res) => {
  try {
    const trip = await prisma.trip.findUnique({
      where: { id: parseInt(req.params.id) }
    })
    if (!trip) return res.status(404).json({ error: 'Trip not found' })
    if (trip.userId !== req.user.id)
      return res.status(403).json({ error: 'Not authorized' })

    await prisma.trip.delete({ where: { id: parseInt(req.params.id) } })
    res.json({ message: 'Trip deleted' })
  } catch (err) {
    res.status(500).json({ error: 'Server error' })
  }
}
