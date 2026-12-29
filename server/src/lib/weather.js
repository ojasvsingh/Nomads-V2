// Weather from Open-Meteo (https://open-meteo.com), which needs no API key.
//   - Within the next 16 days: the daily forecast.
//   - Further ahead: what's typical, from the same dates in each of the last
//     3 years (the historical archive), so it is never presented as a forecast.
// Each request has an 8 second timeout. Answers are cached in memory for an
// hour; failures aren't cached. Any failure becomes WeatherUnavailable, with
// a message that can be shown as is.

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'
const ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive'
const USER_AGENT = 'Nomads/1.0 (travel scrapbook)'
const TIMEOUT_MS = 8_000
const CACHE_TTL_MS = 60 * 60 * 1000
const CACHE_MAX = 500

const FORECAST_DAYS = 16     // today and the 15 days after it
const MAX_RANGE_DAYS = 31
const MAX_AHEAD_DAYS = 365
const TYPICAL_YEARS = 3
const ARCHIVE_LAG_DAYS = 6   // the archive runs a few days behind today
const RAINY_DAY_MM = 1       // a day with at least 1 mm counts as rainy

const DAY_MS = 24 * 60 * 60 * 1000

class WeatherUnavailable extends Error {}
const UNAVAILABLE = "The weather service (Open-Meteo) isn't answering right now. Please try again in a little while."

// ---- dates (UTC, "YYYY-MM-DD") ----

const toDay = (d) => d.toISOString().slice(0, 10)
const parseDay = (s) => new Date(`${s}T00:00:00Z`)
const addDays = (s, n) => toDay(new Date(parseDay(s).getTime() + n * DAY_MS))
const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / DAY_MS)
const todayUtc = () => toDay(new Date())

// The same day `years` years earlier; 29 February becomes the 28th.
function yearsEarlier(s, years) {
  const [y, m, d] = s.split('-').map(Number)
  const target = new Date(Date.UTC(y - years, m - 1, d))
  if (target.getUTCMonth() !== m - 1) return toDay(new Date(Date.UTC(y - years, m - 1, d - 1)))
  return toDay(target)
}

// Checks a date range. Returns null if it's fine, or a sentence explaining
// what's wrong (for Claude to read and fix).
function rangeProblem(start, end, today = todayUtc()) {
  if (start > end) return 'start_date must be on or before end_date.'
  if (daysBetween(start, end) + 1 > MAX_RANGE_DAYS) return `The range can be at most ${MAX_RANGE_DAYS} days.`
  // A day of slack: "today" in UTC can be yesterday for the user.
  if (start < addDays(today, -1)) return 'Dates must be from today onwards.'
  if (end > addDays(today, MAX_AHEAD_DAYS)) return 'Dates can be at most a year ahead.'
  return null
}

// ---- requests with a cache ----

const cache = new Map() // key -> { value, expires }

function cacheGet(key) {
  const hit = cache.get(key)
  if (!hit) return undefined
  if (hit.expires < Date.now()) { cache.delete(key); return undefined }
  return hit.value
}
function cacheSet(key, value) {
  cache.delete(key)
  cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS })
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
}

async function getDaily(base, params, fields) {
  const url = new URL(base)
  url.search = new URLSearchParams(params)
  const key = url.toString()
  const cached = cacheGet(key)
  if (cached !== undefined) return cached

  let data
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (!res.ok) throw new Error(`Open-Meteo responded ${res.status}`)
    data = await res.json()
  } catch (err) {
    console.warn(`Open-Meteo request failed: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`)
    throw new WeatherUnavailable(UNAVAILABLE)
  }
  const daily = data?.daily
  if (!daily || !Array.isArray(daily.time) || !fields.every((f) => Array.isArray(daily[f]))) {
    console.warn('Open-Meteo returned an unexpected response')
    throw new WeatherUnavailable(UNAVAILABLE)
  }
  cacheSet(key, daily)
  return daily
}

// ---- numbers ----

const one = (n) => Math.round(n * 10) / 10 + 0
const fahrenheit = (c) => one((c * 9) / 5 + 32)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
const temps = (c, prefix) => ({ [`${prefix}_c`]: c === null ? null : one(c), [`${prefix}_f`]: c === null ? null : fahrenheit(c) })

// ---- the two kinds of answer ----

async function forecast(latitude, longitude, start, end) {
  const fields = ['temperature_2m_max', 'temperature_2m_min', 'precipitation_probability_max', 'precipitation_sum']
  const daily = await getDaily(FORECAST_URL, {
    latitude, longitude, start_date: start, end_date: end, daily: fields.join(','), timezone: 'auto'
  }, fields)
  return {
    kind: 'forecast',
    note: 'Daily forecast.',
    units: { temperature: '°C and °F', precipitation: 'mm' },
    days: daily.time.map((date, i) => ({
      date,
      ...temps(num(daily.temperature_2m_max[i]), 'high'),
      ...temps(num(daily.temperature_2m_min[i]), 'low'),
      rain_chance_pct: num(daily.precipitation_probability_max[i]),
      precipitation_mm: num(daily.precipitation_sum[i]) === null ? null : one(daily.precipitation_sum[i])
    }))
  }
}

async function typical(latitude, longitude, start, end, today) {
  const span = daysBetween(start, end)
  const latestArchived = addDays(today, -ARCHIVE_LAG_DAYS)
  const ranges = []
  // The same calendar dates in earlier years (a range over the end of
  // February is a day longer in a leap year), skipping any not yet archived.
  for (let k = 1; ranges.length < TYPICAL_YEARS && k <= TYPICAL_YEARS + 2; k++) {
    const s = yearsEarlier(start, k)
    const e = yearsEarlier(end, k)
    if (e <= latestArchived) ranges.push({ year: Number(s.slice(0, 4)), start: s, end: e })
  }
  const fields = ['temperature_2m_max', 'temperature_2m_min', 'precipitation_sum']
  const years = await Promise.all(ranges.map((r) => getDaily(ARCHIVE_URL, {
    latitude, longitude, start_date: r.start, end_date: r.end, daily: fields.join(','), timezone: 'auto'
  }, fields)))

  const highs = years.flatMap((d) => d.temperature_2m_max.map(num)).filter((v) => v !== null)
  const lows = years.flatMap((d) => d.temperature_2m_min.map(num)).filter((v) => v !== null)
  const perYear = years.map((d) => {
    const rain = d.precipitation_sum.map(num).filter((v) => v !== null)
    return { rainy: rain.filter((v) => v >= RAINY_DAY_MM).length, total: rain.reduce((a, b) => a + b, 0) }
  })
  if (!highs.length || !lows.length) throw new WeatherUnavailable("Open-Meteo has no past weather for that place.")
  return {
    kind: 'typical',
    note: `Typical for these dates, based on the last ${TYPICAL_YEARS} years (${ranges.map((r) => r.year).join(', ')}). This is not a forecast.`,
    units: { temperature: '°C and °F', precipitation: 'mm' },
    years: ranges.map((r) => r.year),
    days_in_range: span + 1,
    ...temps(mean(highs), 'average_high'),
    ...temps(mean(lows), 'average_low'),
    average_rainy_days: one(mean(perYear.map((y) => y.rainy))),
    rainy_day_means: `at least ${RAINY_DAY_MM} mm of rain or snow`,
    average_total_precipitation_mm: one(mean(perYear.map((y) => y.total)))
  }
}

// Weather for a rounded coordinate and a range already checked with rangeProblem.
async function getWeather(latitude, longitude, start, end, today = todayUtc()) {
  const lastForecastDay = addDays(today, FORECAST_DAYS - 1)
  return end <= lastForecastDay
    ? forecast(latitude, longitude, start, end)
    : typical(latitude, longitude, start, end, today)
}

module.exports = { getWeather, rangeProblem, WeatherUnavailable, _internals: { yearsEarlier, addDays, cache } }
