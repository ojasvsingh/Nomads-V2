// Reverse geocoding and place search through OpenStreetMap's Nominatim, following its usage
// policy (https://operations.osmfoundation.org/policies/nominatim/):
//   - at most one request per second across the whole server
//   - a User-Agent that identifies the app
//   - results cached, so the same place is never looked up twice
// Coordinates are rounded to 2 decimals (about 1 km) before they leave the
// server, so exact photo locations are never shared.

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/reverse'
const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search'
const SEARCH_LIMIT = 5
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

// One Nominatim request: our User-Agent, a timeout, and an error for any
// non-success response. Callers run it through throttled().
async function fetchNominatim(base, params) {
  const url = new URL(base)
  url.search = new URLSearchParams(params)
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  if (!res.ok) throw new Error(`Nominatim responded ${res.status}`)
  return res.json()
}

const cityOf = (address) => CITY_FIELDS.map((f) => address?.[f]).find(Boolean) || null
const countryCodeOf = (address) =>
  typeof address?.country_code === 'string' && /^[a-z]{2}$/i.test(address.country_code)
    ? address.country_code.toUpperCase()
    : null

async function fetchPlace(lat, lon) {
  const data = await fetchNominatim(NOMINATIM_URL, {
    format: 'jsonv2',
    lat: lat.toFixed(2),
    lon: lon.toFixed(2),
    zoom: '10',
    'accept-language': 'en'
  })

  // Somewhere with no address (open sea, etc.): a valid answer, not a failure.
  if (data.error || !data.address) return { city: null, country: null, countryCode: null }

  const a = data.address
  return { city: cityOf(a), country: a.country || null, countryCode: countryCodeOf(a) }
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

// ---- search: text -> up to 5 places ----

// Searches for places by name. Returns [{ name, type, city, country,
// countryCode, lat, lon }] (type is Nominatim's kind of place, e.g. "city") (coordinates rounded to 2 decimals; up to 5), [] when nothing
// matches, or null if the search failed. Same queue, User-Agent, timeout and
// cache as reverse lookups; failures aren't cached.
async function searchPlaces(query) {
  const q = query.trim().replace(/\s+/g, ' ')
  const key = `search:${q.toLowerCase()}`
  const cached = cacheGet(key)
  if (cached !== undefined) return cached
  if (inFlight.has(key)) return inFlight.get(key)

  const pending = throttled(() => fetchNominatim(NOMINATIM_SEARCH_URL, {
    format: 'jsonv2',
    q,
    limit: String(SEARCH_LIMIT),
    addressdetails: '1',
    'accept-language': 'en'
  }))
    .then((rows) => {
      const seen = new Set()
      const results = []
      for (const r of Array.isArray(rows) ? rows : []) {
        const lat = Number(r.lat)
        const lon = Number(r.lon)
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
        const place = {
          name: r.name || String(r.display_name || '').split(',')[0].trim() || null,
          type: r.addresstype || r.type || null,
          city: cityOf(r.address),
          country: r.address?.country || null,
          countryCode: countryCodeOf(r.address),
          lat: round2(lat),
          lon: round2(lon)
        }
        const dedupe = `${place.name}|${keyFor(place.lat, place.lon)}`
        if (seen.has(dedupe)) continue
        seen.add(dedupe)
        results.push(place)
        if (results.length === SEARCH_LIMIT) break
      }
      cacheSet(key, results)
      return results
    })
    .catch((err) => {
      console.warn(`Place search failed: ${err.message}`)
      return null
    })
    .finally(() => inFlight.delete(key))
  inFlight.set(key, pending)
  return pending
}

module.exports = { reverseMany, searchPlaces, round2 }
