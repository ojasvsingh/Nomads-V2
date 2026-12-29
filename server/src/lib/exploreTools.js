// Read-only tools the Explore agent can call to look at the logged-in user's
// own travel data. Each tool keeps its Anthropic definition and its handler
// together.
//
// Safety rules for every handler:
//   - The user id comes from the server (runTool's first argument), never from
//     Claude's input. Every query is filtered by it.
//   - Inputs are validated; bad input throws ToolInputError, which the agent
//     loop returns to Claude as a tool_result with is_error: true.
//   - Results are small JSON with no user ids, emails, photo links or share
//     tokens. An unknown id, or someone else's, is a normal "not found" result.

const prisma = require('./prisma')
const { TRIP_MEMORY_ORDER } = require('../controllers/tripController')

const MAX_RESULTS = 20
const JOURNAL_MAX = 300
const TRIP_MEMORIES_MAX = 40
const QUERY_MAX = 100

class ToolInputError extends Error {}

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
        "List the user's own trips, newest first: id, name, start and end dates, countries (ISO alpha-3 codes) and how many memories each has. Use the id with get_trip_details.",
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
          countries: t.countryCodes, memory_count: t._count.memories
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
        "Get the user's travel summary: the countries they have marked as visited, how many trips and memories they have, and their first and most recent trip.",
      input_schema: { type: 'object', properties: {}, additionalProperties: false }
    },
    async run(userId, input) {
      knownKeys(input, [])
      const tripSelect = { id: true, name: true, startDate: true, endDate: true }
      const [visited, trips, memories, first, latest] = await Promise.all([
        prisma.visitedCountry.findMany({ where: { userId }, orderBy: { countryName: 'asc' }, select: { countryCode: true, countryName: true } }),
        prisma.trip.count({ where: { userId } }),
        prisma.memory.count({ where: { userId } }),
        prisma.trip.findFirst({ where: { userId }, orderBy: [{ startDate: 'asc' }, { id: 'asc' }], select: tripSelect }),
        prisma.trip.findFirst({ where: { userId }, orderBy: [{ startDate: 'desc' }, { id: 'desc' }], select: tripSelect })
      ])
      const brief = (t) => (t ? { id: t.id, name: t.name, start_date: day(t.startDate), end_date: day(t.endDate) } : null)
      return {
        visited_countries: visited.map((c) => ({ code: c.countryCode, name: c.countryName })),
        visited_country_count: visited.length,
        trip_count: trips,
        memory_count: memories,
        first_trip: brief(first),
        most_recent_trip: brief(latest)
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
    return { block: result(await tool.run(userId, block.input)), ok: true }
  } catch (err) {
    if (err instanceof ToolInputError) return { block: result(`Invalid input: ${err.message}`, true), ok: false }
    console.error(`Explore tool ${block.name} failed:`, err)
    return { block: result("This tool couldn't read the data right now.", true), ok: false }
  }
}

// What the chat shows for a tool, e.g. "Checked your trips".
const toolLabel = (name) => TOOLS[name]?.label || null

module.exports = { TOOL_DEFINITIONS, runTool, toolLabel, ToolInputError, TOOL_NAMES: Object.keys(TOOLS) }
