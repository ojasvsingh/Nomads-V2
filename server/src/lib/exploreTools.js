// Read-only tools the Explore agent can call: the logged-in user's own travel
// data, plus two outside services (place search through OpenStreetMap's
// Nominatim, and weather from Open-Meteo). Each tool keeps its Anthropic
// definition and its handler together.
//
// Safety rules for every handler:
//   - The user id comes from the server (runTool's first argument), never from
//     Claude's input. Every query is filtered by it.
//   - Inputs are validated; bad input throws ToolInputError, which the agent
//     loop returns to Claude as a tool_result with is_error: true.
//   - Results are small JSON with no user ids, emails, photo links or share
//     tokens. An unknown id, or someone else's, is a normal "not found" result.
//   - An outside service that fails throws ToolUnavailable: a friendly
//     is_error result, not a server error.
//   - Nothing about the user is sent to outside services: only the place name
//     or coordinates and dates that Claude asks about.

const prisma = require('./prisma')
const { TRIP_MEMORY_ORDER } = require('../controllers/tripController')
const { searchPlaces, round2 } = require('./geocoder')
const { getWeather, rangeProblem, WeatherUnavailable } = require('./weather')
const { consumeAll, userKey } = require('./limits')
const { cleanPlan, upcomingWhere, isUpcoming, NAME_MAX, COUNTRIES_MAX, DAYS_MAX, PLAN_NOTES_MAX } = require('./tripPlan')

const MAX_RESULTS = 20
const JOURNAL_MAX = 300
const TRIP_MEMORIES_MAX = 40
const QUERY_MAX = 100
const PLACE_QUERY_MAX = 200
const PLACES_MAX = 5

class ToolInputError extends Error {}
class ToolUnavailable extends Error {}

// ---- input checks ----

const knownKeys = (input, allowed) => {
  if (input === undefined || input === null) return {}
  if (typeof input !== 'object' || Array.isArray(input)) throw new ToolInputError('Input must be an object.')
  const extra = Object.keys(input).filter((k) => !allowed.includes(k))
  if (extra.length) throw new ToolInputError(`Unknown field(s): ${extra.join(', ')}.`)
  return input
}

const optionalLimit = (v, fallback) => {
  if (v === undefined || v === null) return fallback
  if (!Number.isInteger(v) || v < 1) throw new ToolInputError('limit must be a whole number of at least 1.')
  return Math.min(v, MAX_RESULTS)
}

const requiredId = (v, name) => {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v
  if (!Number.isSafeInteger(n) || n < 1) throw new ToolInputError(`${name} must be a positive whole number.`)
  return n
}

// "YYYY-MM-DD" -> Date at UTC midnight (dates are stored that way).
const optionalDate = (v, name) => {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ToolInputError(`${name} must be a date like 2024-06-30.`)
  const d = new Date(`${v}T00:00:00Z`)
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new ToolInputError(`${name} is not a real date.`)
  return d
}

const requiredDate = (v, name) => {
  const d = optionalDate(v, name)
  if (!d) throw new ToolInputError(`${name} is required (YYYY-MM-DD).`)
  return v
}

const placeQuery = (v, name) => {
  if (typeof v !== 'string' || v.trim().length < 2 || v.trim().length > PLACE_QUERY_MAX)
    throw new ToolInputError(`${name} must be between 2 and ${PLACE_QUERY_MAX} characters.`)
  return v.trim()
}

const coordinate = (v, name, max) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < -max || v > max)
    throw new ToolInputError(`${name} must be a number from -${max} to ${max}.`)
  return round2(v)
}

// A Nominatim search, counted against the user's daily place-lookup limit
// (the same one the memory form's place search uses).
async function findPlaces(userId, query) {
  const limit = await consumeAll([['placesUser', userKey(userId)]])
  if (!limit.ok) throw new ToolUnavailable("The user has reached today's limit for place lookups. Try again tomorrow.")
  const results = await searchPlaces(query)
  if (results === null) throw new ToolUnavailable("Place search (OpenStreetMap) isn't answering right now. Please try again in a little while.")
  return results
}

// ---- output helpers ----

const day = (d) => (d ? d.toISOString().slice(0, 10) : null)
const cut = (text, max) => {
  if (!text) return null
  const chars = Array.from(text.trim())
  return chars.length > max ? `${chars.slice(0, max).join('').trimEnd()}…` : chars.join('')
}
const notFound = (message) => ({ found: false, message })

// ---- tools ----

const TOOLS = {
  list_my_trips: {
    label: 'Checked your trips',
    definition: {
      name: 'list_my_trips',
      description:
        "List the user's own trips, newest first: id, name, start and end dates, countries (ISO alpha-3 codes) and how many memories each has. Trips that haven't started yet are marked upcoming: true (planned, not travelled). Use the id with get_trip_details.",
      input_schema: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: MAX_RESULTS, description: `How many trips to return (default 10, at most ${MAX_RESULTS}).` }
        },
        additionalProperties: false
      }
    },
    async run(userId, input) {
      const { limit } = knownKeys(input, ['limit'])
      const take = optionalLimit(limit, 10)
      const [trips, total] = await Promise.all([
        prisma.trip.findMany({
          where: { userId },
          orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
          take,
          select: { id: true, name: true, startDate: true, endDate: true, countryCodes: true, _count: { select: { memories: true } } }
        }),
        prisma.trip.count({ where: { userId } })
      ])
      return {
        total_trips: total,
        trips: trips.map((t) => ({
          id: t.id, name: t.name, start_date: day(t.startDate), end_date: day(t.endDate),
          countries: t.countryCodes, memory_count: t._count.memories,
          ...(isUpcoming(t) && { upcoming: true })
        }))
      }
    }
  },

  get_trip_details: {
    label: 'Looked at a trip',
    definition: {
      name: 'get_trip_details',
      description:
        `Get one of the user's trips with its memories in order: title, dates, city, country and journal text (cut to ${JOURNAL_MAX} characters). Needs a trip id from list_my_trips or search_my_memories.`,
      input_schema: {
        type: 'object',
        properties: { trip_id: { type: 'integer', description: 'The trip id.' } },
        required: ['trip_id'],
        additionalProperties: false
      }
    },
    async run(userId, input) {
      const { trip_id } = knownKeys(input, ['trip_id'])
      const id = requiredId(trip_id, 'trip_id')
      const trip = await prisma.trip.findFirst({
        where: { id, userId },
        select: {
          name: true, startDate: true, endDate: true, countryCodes: true,
          _count: { select: { memories: true } },
          memories: {
            orderBy: TRIP_MEMORY_ORDER,
            take: TRIP_MEMORIES_MAX,
            select: { title: true, visitedAt: true, visitedAtEnd: true, city: true, country: true, description: true }
          }
        }
      })
      if (!trip) return notFound(`There's no trip with id ${id} in the user's account.`)
      return {
        found: true,
        trip: {
          id, name: trip.name, start_date: day(trip.startDate), end_date: day(trip.endDate), countries: trip.countryCodes,
          ...(isUpcoming(trip) && { upcoming: true }),
          memory_count: trip._count.memories,
          ...(trip._count.memories > trip.memories.length && { memories_shown: trip.memories.length }),
          memories: trip.memories.map((m) => ({
            title: m.title, date: day(m.visitedAt), end_date: day(m.visitedAtEnd),
            city: m.city, country: m.country, journal: cut(m.description, JOURNAL_MAX)
          }))
        }
      }
    }
  },

  search_my_memories: {
    label: 'Searched your memories',
    definition: {
      name: 'search_my_memories',
      description:
        `Search the user's own memories. query matches title, journal text and city (case-insensitive). Filter by country (ISO alpha-3 code, e.g. PRT) and/or a date range. Returns at most ${MAX_RESULTS}, newest first, with the trip each belongs to. All fields are optional; with none it returns the latest memories.`,
      input_schema: {
        type: 'object',
        properties: {
          query: { type: 'string', maxLength: QUERY_MAX, description: 'Words to look for, e.g. "hiking" or "Lisbon".' },
          country_code: { type: 'string', description: 'ISO 3166-1 alpha-3 country code, e.g. JPN.' },
          from_date: { type: 'string', description: 'Earliest date, YYYY-MM-DD.' },
          to_date: { type: 'string', description: 'Latest date, YYYY-MM-DD.' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_RESULTS, description: `Default 10, at most ${MAX_RESULTS}.` }
        },
        additionalProperties: false
      }
    },
    async run(userId, input) {
      const { query, country_code, from_date, to_date, limit } =
        knownKeys(input, ['query', 'country_code', 'from_date', 'to_date', 'limit'])
      if (query !== undefined && query !== null && typeof query !== 'string') throw new ToolInputError('query must be text.')
      const q = (query || '').trim()
      if (q.length > QUERY_MAX) throw new ToolInputError(`query must be at most ${QUERY_MAX} characters.`)
      let code = null
      if (country_code !== undefined && country_code !== null && country_code !== '') {
        if (typeof country_code !== 'string' || !/^[A-Za-z]{3}$/.test(country_code.trim()))
          throw new ToolInputError('country_code must be a 3-letter ISO alpha-3 code, e.g. JPN.')
        code = country_code.trim().toUpperCase()
      }
      const from = optionalDate(from_date, 'from_date')
      const to = optionalDate(to_date, 'to_date')
      if (from && to && from > to) throw new ToolInputError('from_date must be on or before to_date.')
      const take = optionalLimit(limit, 10)

      const and = [{ userId }]
      if (q) and.push({ OR: ['title', 'description', 'city'].map((f) => ({ [f]: { contains: q, mode: 'insensitive' } })) })
      if (code) and.push({ countryCode: { equals: code, mode: 'insensitive' } })
      // Overlaps the range: starts on or before to_date, ends on or after from_date.
      if (to) and.push({ visitedAt: { lte: to } })
      if (from) and.push({ OR: [{ visitedAtEnd: { gte: from } }, { visitedAtEnd: null, visitedAt: { gte: from } }] })
      const where = { AND: and }

      const [memories, total] = await Promise.all([
        prisma.memory.findMany({
          where,
          orderBy: [{ visitedAt: 'desc' }, { id: 'desc' }],
          take,
          select: {
            title: true, visitedAt: true, visitedAtEnd: true, city: true, country: true, countryCode: true, description: true,
            trip: { select: { id: true, name: true } }
          }
        }),
        prisma.memory.count({ where })
      ])
      return {
        total_matches: total,
        memories: memories.map((m) => ({
          title: m.title, date: day(m.visitedAt), end_date: day(m.visitedAtEnd), city: m.city,
          country: m.country, country_code: m.countryCode, journal: cut(m.description, JOURNAL_MAX),
          trip: m.trip ? { id: m.trip.id, name: m.trip.name } : null
        }))
      }
    }
  },

  get_travel_stats: {
    label: 'Checked your travel stats',
    definition: {
      name: 'get_travel_stats',
      description:
        "Get the user's travel summary: the countries they have visited, how many trips and memories they have, and their first and most recent trip. Upcoming (planned) trips are left out and only counted in upcoming_trip_count.",
      input_schema: { type: 'object', properties: {}, additionalProperties: false }
    },
    async run(userId, input) {
      knownKeys(input, [])
      const tripSelect = { id: true, name: true, startDate: true, endDate: true }
      // Travelled trips only: an upcoming trip counts once its start date has passed.
      const travelled = { userId, NOT: upcomingWhere() }
      const [visited, trips, upcoming, memories, first, latest] = await Promise.all([
        prisma.visitedCountry.findMany({ where: { userId }, orderBy: { countryName: 'asc' }, select: { countryCode: true, countryName: true } }),
        prisma.trip.count({ where: travelled }),
        prisma.trip.count({ where: { userId, ...upcomingWhere() } }),
        prisma.memory.count({ where: { userId } }),
        prisma.trip.findFirst({ where: travelled, orderBy: [{ startDate: 'asc' }, { id: 'asc' }], select: tripSelect }),
        prisma.trip.findFirst({ where: travelled, orderBy: [{ startDate: 'desc' }, { id: 'desc' }], select: tripSelect })
      ])
      const brief = (t) => (t ? { id: t.id, name: t.name, start_date: day(t.startDate), end_date: day(t.endDate) } : null)
      return {
        visited_countries: visited.map((c) => ({ code: c.countryCode, name: c.countryName })),
        visited_country_count: visited.length,
        trip_count: trips,
        upcoming_trip_count: upcoming,
        memory_count: memories,
        first_trip: brief(first),
        most_recent_trip: brief(latest)
      }
    }
  },

  search_places: {
    label: 'Looked up places',
    sources: () => ['openstreetmap'],
    definition: {
      name: 'search_places',
      description:
        `Look up a place by name with OpenStreetMap: up to ${PLACES_MAX} matches with name, type (city, country, national park...), country, country code and latitude/longitude. Use it when you're unsure where a place is or which one the user means.`,
      input_schema: {
        type: 'object',
        properties: {
          query: { type: 'string', minLength: 2, maxLength: PLACE_QUERY_MAX, description: 'The place, e.g. "Porto" or "Torres del Paine".' },
          limit: { type: 'integer', minimum: 1, maximum: PLACES_MAX, description: `Default ${PLACES_MAX}.` }
        },
        required: ['query'],
        additionalProperties: false
      }
    },
    async run(userId, input) {
      const { query, limit } = knownKeys(input, ['query', 'limit'])
      const q = placeQuery(query, 'query')
      const take = Math.min(optionalLimit(limit, PLACES_MAX), PLACES_MAX)
      const places = (await findPlaces(userId, q)).slice(0, take)
      if (!places.length) return notFound(`No places found for "${q}".`)
      return {
        found: true,
        places: places.map((p) => ({
          name: p.name, type: p.type, country: p.country, country_code: p.countryCode, latitude: p.lat, longitude: p.lon
        }))
      }
    }
  },

  get_weather: {
    label: 'Checked the weather',
    // A place name is looked up on OpenStreetMap first.
    sources: (input) => (input && typeof input.place === 'string' && !(typeof input.latitude === 'number' && typeof input.longitude === 'number')
      ? ['open-meteo', 'openstreetmap'] : ['open-meteo']),
    definition: {
      name: 'get_weather',
      description:
        'Weather for a place and dates, from Open-Meteo. Give a place name, or latitude and longitude. Dates are YYYY-MM-DD, from today up to a year ahead, at most 31 days. ' +
        'If the whole range is within the next 16 days the result is a daily forecast (kind "forecast"). Otherwise it is what is typical for those dates, averaged over the last 3 years (kind "typical"): never present that as a forecast. ' +
        'Temperatures in °C and °F, precipitation in mm.',
      input_schema: {
        type: 'object',
        properties: {
          place: { type: 'string', maxLength: PLACE_QUERY_MAX, description: 'Place name, e.g. "Kyoto". Not needed if you give coordinates.' },
          latitude: { type: 'number', minimum: -90, maximum: 90 },
          longitude: { type: 'number', minimum: -180, maximum: 180 },
          start_date: { type: 'string', description: 'First day, YYYY-MM-DD.' },
          end_date: { type: 'string', description: 'Last day, YYYY-MM-DD.' }
        },
        required: ['start_date', 'end_date'],
        additionalProperties: false
      }
    },
    async run(userId, input) {
      const { place, latitude, longitude, start_date, end_date } =
        knownKeys(input, ['place', 'latitude', 'longitude', 'start_date', 'end_date'])
      const start = requiredDate(start_date, 'start_date')
      const end = requiredDate(end_date, 'end_date')
      const problem = rangeProblem(start, end)
      if (problem) throw new ToolInputError(problem)

      let location
      const hasLat = latitude !== undefined && latitude !== null
      const hasLon = longitude !== undefined && longitude !== null
      if (hasLat || hasLon) {
        if (!(hasLat && hasLon)) throw new ToolInputError('Give both latitude and longitude, or a place name.')
        location = { name: typeof place === 'string' ? place.trim() || null : null, latitude: coordinate(latitude, 'latitude', 90), longitude: coordinate(longitude, 'longitude', 180) }
      } else {
        if (place === undefined || place === null) throw new ToolInputError('Give a place name, or latitude and longitude.')
        const q = placeQuery(place, 'place')
        const [best] = await findPlaces(userId, q)
        if (!best) return notFound(`Couldn't find a place called "${q}". Try a more specific name, or give coordinates.`)
        location = { name: best.name, country: best.country, latitude: best.lat, longitude: best.lon }
      }

      try {
        return { found: true, location, ...(await getWeather(location.latitude, location.longitude, start, end)) }
      } catch (err) {
        if (err instanceof WeatherUnavailable) throw new ToolUnavailable(err.message)
        throw err
      }
    }
  },

  propose_trip: {
    label: 'Drafted a trip plan',
    definition: {
      name: 'propose_trip',
      description:
        "Propose a trip plan the user can save to their trips with one click. This saves nothing: it checks the plan and shows the user a card with a Save button under your reply. " +
        `Rules: name up to ${NAME_MAX} characters; 1 to ${COUNTRIES_MAX} ISO 3166-1 alpha-3 country codes (e.g. JPN); real dates, end on or after start, at most ${DAYS_MAX} days; ` +
        `itinerary_markdown is a day-by-day plan in markdown, up to ${PLAN_NOTES_MAX} characters. If the result has errors, fix them and call it again.`,
      input_schema: {
        type: 'object',
        properties: {
          name: { type: 'string', maxLength: NAME_MAX, description: 'Trip name, e.g. "Kyoto & Osaka in spring".' },
          country_codes: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: COUNTRIES_MAX, description: 'ISO 3166-1 alpha-3 codes.' },
          start_date: { type: 'string', description: 'YYYY-MM-DD' },
          end_date: { type: 'string', description: 'YYYY-MM-DD' },
          itinerary_markdown: { type: 'string', maxLength: PLAN_NOTES_MAX, description: 'Day-by-day itinerary in markdown.' }
        },
        required: ['name', 'country_codes', 'start_date', 'end_date', 'itinerary_markdown'],
        additionalProperties: false
      }
    },
    // Only checks; the user saves it with the button (POST /api/explore/plans/save).
    async run(userId, input) {
      const { name, country_codes, start_date, end_date, itinerary_markdown } =
        knownKeys(input, ['name', 'country_codes', 'start_date', 'end_date', 'itinerary_markdown'])
      const { plan, errors } = cleanPlan({
        name, countryCodes: country_codes, startDate: start_date, endDate: end_date, itinerary: itinerary_markdown
      })
      if (errors) throw new ToolInputError(`The plan needs fixing: ${errors.join(' ')}`)
      return {
        ok: true,
        message: 'The plan is shown to the user as a card with a "Save as trip" button. It is NOT saved until they click it.',
        plan: {
          name: plan.name, country_codes: plan.countryCodes, start_date: plan.startDate, end_date: plan.endDate,
          itinerary_characters: plan.itinerary.length
        },
        _plan: plan
      }
    }
  }
}

// Tool definitions to send with each request.
const TOOL_DEFINITIONS = Object.values(TOOLS).map((t) => t.definition)

// Runs one tool_use block for the given user. Always resolves to a
// tool_result block; failures become is_error results Claude can read.
async function runTool(userId, block) {
  const tool = Object.prototype.hasOwnProperty.call(TOOLS, block.name) ? TOOLS[block.name] : null
  const result = (content, isError) => ({
    type: 'tool_result', tool_use_id: block.id, content: typeof content === 'string' ? content : JSON.stringify(content),
    ...(isError && { is_error: true })
  })
  if (!tool) return { block: result(`Unknown tool: ${block.name}`, true), ok: false }
  try {
    const data = await tool.run(userId, block.input)
    // Fields starting with _ are for the server only (e.g. propose_trip's cleaned plan).
    const visible = Object.fromEntries(Object.entries(data).filter(([k]) => !k.startsWith('_')))
    return { block: result(visible), ok: true, data }
  } catch (err) {
    if (err instanceof ToolInputError) return { block: result(`Invalid input: ${err.message}`, true), ok: false }
    if (err instanceof ToolUnavailable) return { block: result(err.message, true), ok: false }
    console.error(`Explore tool ${block.name} failed:`, err)
    return { block: result("This tool couldn't read the data right now.", true), ok: false }
  }
}

// What the chat shows for a tool, e.g. "Checked your trips".
const toolLabel = (name) => (Object.prototype.hasOwnProperty.call(TOOLS, name) ? TOOLS[name].label : null)

// Outside data a tool call used, for the attribution under a reply:
// 'openstreetmap' and/or 'open-meteo'.
const toolSources = (name, input) =>
  (Object.prototype.hasOwnProperty.call(TOOLS, name) && TOOLS[name].sources ? TOOLS[name].sources(input) : [])

module.exports = { TOOL_DEFINITIONS, runTool, toolLabel, toolSources, ToolInputError, ToolUnavailable, TOOL_NAMES: Object.keys(TOOLS) }
