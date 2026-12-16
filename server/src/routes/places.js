const router = require('express').Router()
const authMiddleware = require('../middleware/auth')
const { reverseMany } = require('../lib/geocoder')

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

  try {
    const results = await reverseMany(coords)
    res.json({ results })
  } catch (err) {
    console.error('Place lookup error:', err)
    res.status(500).json({ error: 'Server error' })
  }
})

module.exports = router
