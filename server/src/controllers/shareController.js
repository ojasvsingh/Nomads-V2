// Shareable trip links.
//
// Owner (logged in):  POST   /api/trips/:id/share             create a link (or return the existing one)
//                     POST   /api/trips/:id/share/regenerate  replace it with a new link
//                     DELETE /api/trips/:id/share             turn the link off
// Anyone:             GET    /api/share/:token                the shared trip
//
// A link only shows anything while the trip is public, and then only the
// memories that pass the visibility rule (lib/visibility.js).

const crypto = require('crypto')
const { blockUnverified } = require('../lib/emailVerification')
const prisma = require('../lib/prisma')
const { toUrl } = require('../lib/storage')
const { memoryVisibleToOthersWhere } = require('../lib/visibility')
const { TRIP_MEMORY_ORDER } = require('./tripController')
const { consumeAll, sendTooMany, ipKey } = require('../lib/limits')

// 24 random bytes -> 32 base64url characters (192 bits: unguessable).
const newToken = () => crypto.randomBytes(24).toString('base64url')
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/

// One answer for every "no": unknown token, link turned off, or private trip.
const NOT_FOUND = { error: "This link isn't available. It may have been turned off, or the trip is no longer shared." }

// ---------- owner ----------

async function ownTrip(req, res) {
  const id = Number(req.params.id)
  if (!Number.isInteger(id)) {
    res.status(404).json({ error: 'Trip not found' })
    return null
  }
  const trip = await prisma.trip.findUnique({ where: { id } })
  if (!trip) {
    res.status(404).json({ error: 'Trip not found' })
    return null
  }
  if (trip.userId !== req.user.id) {
    res.status(403).json({ error: 'Not authorized' })
    return null
  }
  return trip
}

// What the share dialog shows.
async function shareStatus(trip) {
  const [totalMemories, publicMemories] = await Promise.all([
    prisma.memory.count({ where: { tripId: trip.id } }),
    prisma.memory.count({ where: { tripId: trip.id, isPublic: true } })
  ])
  return {
    shareToken: trip.shareToken,
    sharedAt: trip.sharedAt,
    isPublic: trip.isPublic,
    totalMemories,
    // Shown on the shared page: public memories, while the trip is public.
    publicMemories: trip.isPublic ? publicMemories : 0
  }
}

// Saves a new random token, trying again in the (practically impossible)
// case of a clash with another trip's token.
async function saveNewToken(tripId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.trip.update({ where: { id: tripId }, data: { shareToken: newToken(), sharedAt: new Date() } })
    } catch (err) {
      if (err.code !== 'P2002') throw err
    }
  }
  throw new Error('Could not create a unique share token')
}

exports.createShare = async (req, res) => {
  try {
    const trip = await ownTrip(req, res)
    if (!trip) return
    if (await blockUnverified(req, res, 'share trips')) return
    const shared = trip.shareToken ? trip : await saveNewToken(trip.id)
    res.json(await shareStatus(shared))
  } catch (err) {
    console.error('Create share link error:', err)
    res.status(500).json({ error: 'Server error' })
  }
}

exports.regenerateShare = async (req, res) => {
  try {
    const trip = await ownTrip(req, res)
    if (!trip) return
    if (await blockUnverified(req, res, 'share trips')) return
    res.json(await shareStatus(await saveNewToken(trip.id)))
  } catch (err) {
    console.error('Regenerate share link error:', err)
    res.status(500).json({ error: 'Server error' })
  }
}

exports.stopShare = async (req, res) => {
  try {
    const trip = await ownTrip(req, res)
    if (!trip) return
    const updated = await prisma.trip.update({ where: { id: trip.id }, data: { shareToken: null, sharedAt: null } })
    res.json(await shareStatus(updated))
  } catch (err) {
    console.error('Turn off share link error:', err)
    res.status(500).json({ error: 'Server error' })
  }
}

// ---------- public ----------

exports.getSharedTrip = async (req, res) => {
  const limit = await consumeAll([['shareViewIp', ipKey(req)]])
  if (!limit.ok) return sendTooMany(res, limit.blocked)

  // Shared pages change when the owner edits them, and photo links expire.
  res.set('Cache-Control', 'no-store')
  res.set('X-Robots-Tag', 'noindex')

  const token = String(req.params.token || '')
  if (!TOKEN_RE.test(token)) return res.status(404).json(NOT_FOUND)

  try {
    const trip = await prisma.trip.findUnique({
      where: { shareToken: token },
      select: {
        id: true,
        isPublic: true,
        name: true,
        startDate: true,
        endDate: true,
        countryCodes: true,
        coverPhoto: true,
        user: { select: { displayName: true, username: true } },
        memories: {
          where: memoryVisibleToOthersWhere,
          orderBy: TRIP_MEMORY_ORDER,
          select: {
            title: true, visitedAt: true, visitedAtEnd: true, startTime: true,
            latitude: true, longitude: true, city: true, country: true, countryCode: true,
            description: true, photos: true
          }
        }
      }
    })
    if (!trip || !trip.isPublic) return res.status(404).json(NOT_FOUND)

    // The cover is only shown if it isn't one of a hidden memory's photos.
    const hidden = await prisma.memory.findMany({
      where: { tripId: trip.id, NOT: memoryVisibleToOthersWhere },
      select: { photos: true }
    })
    const hiddenPhotos = new Set(hidden.flatMap((m) => m.photos))
    const shownPhotos = new Set(trip.memories.flatMap((m) => m.photos))
    const cover = trip.coverPhoto && (!hiddenPhotos.has(trip.coverPhoto) || shownPhotos.has(trip.coverPhoto))
      ? await toUrl(trip.coverPhoto)
      : null

    res.json({
      name: trip.name,
      startDate: trip.startDate,
      endDate: trip.endDate,
      countryCodes: trip.countryCodes,
      coverPhoto: cover,
      sharedBy: trip.user.displayName || trip.user.username,
      memories: await Promise.all(trip.memories.map(async (m, i) => ({
        id: i + 1, // position only; real ids aren't shared
        title: m.title,
        visitedAt: m.visitedAt,
        visitedAtEnd: m.visitedAtEnd,
        startTime: m.startTime,
        latitude: m.latitude,
        longitude: m.longitude,
        city: m.city,
        country: m.country,
        countryCode: m.countryCode,
        description: m.description,
        photos: await Promise.all(m.photos.map(toUrl))
      })))
    })
  } catch (err) {
    console.error('Shared trip error:', err)
    res.status(500).json({ error: 'Something went wrong on our side. Please try again.' })
  }
}
