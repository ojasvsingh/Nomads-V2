const router = require('express').Router()
const authMiddleware = require('../middleware/auth')
const { reverseMany, searchPlaces } = require('../lib/geocoder')
const { consumeAll, sendTooMany, userKey } = require('../lib/limits')

// Each place counts toward the daily lookup limit (a search counts as one).
async function placeLimit(req, res, amount) {
  const limit = await consumeAll([['placesUser', userKey(req.user.id), amount]])
  if (!limit.ok) {
    sendTooMany(res, limit.blocked)
    return false
  }
  return true
}

const MAX_COORDINATES = 50

router.use(authMiddleware)

// POST /api/places/reverse
// Body:     { coordinates: [{ lat, lon }, ...] }   (1 to 50)
// Response: { results: [{ lat, lon, city, country, countryCode } | null, ...] }
//           in the same order as the input; null means that lookup failed.
//           lat/lon are the rounded values that were actually looked up.
router.post('/reverse', async (req, res) => {
  const coords = req.body?.coordinates
  if (!Array.isArray(coords) || coords.length === 0)
    return res.status(400).json({ error: 'coordinates must be a non-empty array' })
  if (coords.length > MAX_COORDINATES)
    return res.status(400).json({ error: `At most ${MAX_COORDINATES} coordinates per request` })

  for (let i = 0; i < coords.length; i++) {
    const c = coords[i]
    const ok =
      c && typeof c === 'object' &&
      typeof c.lat === 'number' && Number.isFinite(c.lat) && c.lat >= -90 && c.lat <= 90 &&
      typeof c.lon === 'number' && Number.isFinite(c.lon) && c.lon >= -180 && c.lon <= 180
    if (!ok)
      return res.status(400).json({ error: `coordinates[${i}] must be { lat: -90..90, lon: -180..180 }` })
  }

  if (!(await placeLimit(req, res, coords.length))) return

  try {
    const results = await reverseMany(coords)
    res.json({ results })
  } catch (err) {
    console.error('Place lookup error:', err)
    res.status(500).json({ error: 'Server error' })
  }
})

// POST /api/places/search
// Body:     { query: "Sintra" }   (2 to 200 characters)
// Response: { results: [{ name, type, city, country, countryCode, lat, lon }] }   up to 5,
//           coordinates rounded to 2 decimals. 502 if the search service failed.
// Nominatim doesn't allow autocomplete, so clients call this only when the
// user asks (a Search button or Enter), never while typing.
router.post('/search', async (req, res) => {
  const query = typeof req.body?.query === 'string' ? req.body.query.trim() : ''
  if (query.length < 2 || query.length > 200)
    return res.status(400).json({ error: 'Type between 2 and 200 characters to search' })
  if (!(await placeLimit(req, res, 1))) return

  try {
    const results = await searchPlaces(query)
    if (results === null)
      return res.status(502).json({ error: "Place search isn't available right now. Please try again." })
    res.json({ results })
  } catch (err) {
    console.error('Place search error:', err)
    res.status(500).json({ error: 'Server error' })
  }
})

module.exports = router
