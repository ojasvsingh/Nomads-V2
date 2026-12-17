// A memory's place and time fields (latitude, longitude, city, startTime):
// the one set of rules shared by POST/PUT /api/memories and trip import.

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/ // "HH:MM"
const CITY_MAX = 200
const FIELDS = ['latitude', 'longitude', 'city', 'startTime']

// Rounds to 2 decimals (about 1 km) and normalises -0 to 0.
const round2 = (n) => Math.round(n * 100) / 100 + 0

const sent = (body, key) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined

// Returns an error message, or null when the fields are fine. Missing and
// null fields are always fine; an empty string counts as null.
function placeFieldsError(body) {
  if (!body || typeof body !== 'object') return null
  const lat = blankToNull(body.latitude)
  const lon = blankToNull(body.longitude)
  if ((lat == null) !== (lon == null)) return 'latitude and longitude go together'
  if (lat != null && !(isNum(lat) && Math.abs(lat) <= 90 && isNum(lon) && Math.abs(lon) <= 180))
    return 'invalid coordinates'
  // On an update, sending one of the pair without the other would leave half a location.
  if (sent(body, 'latitude') !== sent(body, 'longitude')) return 'latitude and longitude go together'
  const city = blankToNull(body.city)
  if (city != null && (typeof city !== 'string' || city.length > CITY_MAX)) return 'invalid city'
  const time = blankToNull(body.startTime)
  if (time != null && !(typeof time === 'string' && TIME_RE.test(time))) return 'start time must be HH:MM'
  return null
}

// Prisma data for these fields. Creating: every field, null when missing.
// Updating (partial: true): only the fields that were sent; null clears.
function placeData(body, { partial = false } = {}) {
  const data = {}
  for (const key of FIELDS) {
    if (partial && !sent(body, key)) continue
    const value = blankToNull(body[key])
    if (key === 'latitude' || key === 'longitude') data[key] = value == null ? null : round2(value)
    else data[key] = value == null ? null : String(value).trim() || null
  }
  return data
}

function blankToNull(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? null : v
}
const isNum = (n) => typeof n === 'number' && Number.isFinite(n)

module.exports = { placeFieldsError, placeData, round2, TIME_RE }
