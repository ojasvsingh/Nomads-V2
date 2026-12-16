// Reverse geocoding through OpenStreetMap's Nominatim, following its usage
// policy (https://operations.osmfoundation.org/policies/nominatim/):
//   - at most one request per second across the whole server
//   - a User-Agent that identifies the app
//   - results cached, so the same place is never looked up twice
// Coordinates are rounded to 2 decimals (about 1 km) before they leave the
// server, so exact photo locations are never shared.

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/reverse'
const USER_AGENT = 'Nomads/1.0 (travel scrapbook; +https://github.com/ojasvsingh/Nomads-V2)'
const MIN_INTERVAL_MS = 1050 // a little over 1s, for margin
const TIMEOUT_MS = 10000
const CACHE_MAX = 2000
const CITY_FIELDS = ['city', 'town', 'village', 'municipality', 'county', 'state']

// Rounds to 2 decimals and normalises -0 to 0.
const round2 = (n) => Math.round(n * 100) / 100 + 0

const keyFor = (lat, lon) => `${lat.toFixed(2)},${lon.toFixed(2)}`

// ---- size-limited cache (least recently used is evicted first) ----
const cache = new Map()
function cacheGet(key) {
  if (!cache.has(key)) return undefined
  const value = cache.get(key)
  cache.delete(key)
  cache.set(key, value)
  return value
}
function cacheSet(key, value) {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
}

// ---- one request at a time, at least MIN_INTERVAL_MS apart ----
let queue = Promise.resolve()
let lastStart = 0
function throttled(fn) {
  const run = queue.then(async () => {
    const wait = lastStart + MIN_INTERVAL_MS - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    lastStart = Date.now()
    return fn()
  })
  queue = run.catch(() => {})
  return run
}

// Identical lookups already waiting in the queue share one request.
const inFlight = new Map()

async function fetchPlace(lat, lon) {
  const url = new URL(NOMINATIM_URL)
  url.search = new URLSearchParams({
    format: 'jsonv2',
    lat: lat.toFixed(2),
    lon: lon.toFixed(2),
    zoom: '10',
    'accept-language': 'en'
  })
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  if (!res.ok) throw new Error(`Nominatim responded ${res.status}`)
  const data = await res.json()

  // Somewhere with no address (open sea, etc.): a valid answer, not a failure.
  if (data.error || !data.address) return { city: null, country: null, countryCode: null }

  const a = data.address
  const city = CITY_FIELDS.map((f) => a[f]).find(Boolean) || null
  const code = typeof a.country_code === 'string' && /^[a-z]{2}$/i.test(a.country_code)
    ? a.country_code.toUpperCase()
    : null
  return { city, country: a.country || null, countryCode: code }
}

// Looks up one already-rounded coordinate. Returns { city, country,
// countryCode } (fields may be null where there's no place), or null if the
// lookup failed. Failures aren't cached, so they can be retried.
async function lookup(lat, lon) {
  const key = keyFor(lat, lon)
  const cached = cacheGet(key)
  if (cached !== undefined) return cached
  if (inFlight.has(key)) return inFlight.get(key)

  const pending = throttled(() => fetchPlace(lat, lon))
    .then((place) => {
      cacheSet(key, place)
      return place
    })
    .catch((err) => {
      console.warn(`Place lookup failed for ${key}: ${err.message}`)
      return null
    })
    .finally(() => inFlight.delete(key))
  inFlight.set(key, pending)
  return pending
}

// Looks up many coordinates. Rounds, removes duplicates, then returns one
// result per input in the same order: { lat, lon, city, country, countryCode }
// with the rounded coordinates, or null where that lookup failed.
async function reverseMany(coords) {
  const rounded = coords.map(({ lat, lon }) => ({ lat: round2(lat), lon: round2(lon) }))
  const unique = new Map()
  for (const c of rounded) {
    const key = keyFor(c.lat, c.lon)
    if (!unique.has(key)) unique.set(key, c)
  }
  // Queued in order; the throttle spaces them out.
  const results = new Map(
    await Promise.all([...unique].map(async ([key, c]) => [key, await lookup(c.lat, c.lon)]))
  )
  return rounded.map((c) => {
    const place = results.get(keyFor(c.lat, c.lon))
    return place ? { lat: c.lat, lon: c.lon, ...place } : null
  })
}

module.exports = { reverseMany, round2 }
