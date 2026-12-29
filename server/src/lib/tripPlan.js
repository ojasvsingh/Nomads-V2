// Trip plans proposed by the Explore agent: checking and cleaning them, and
// the small rules shared by the propose_trip tool, the save endpoint and the
// trip forms.

const countries = require('i18n-iso-countries')
countries.registerLocale(require('i18n-iso-countries/langs/en.json'))

const NAME_MAX = 100
const COUNTRIES_MAX = 10
const DAYS_MAX = 60
const PLAN_NOTES_MAX = 8000
const DAY_MS = 24 * 60 * 60 * 1000

// Trips store ISO 3166-1 alpha-3 codes ("JPN"), the same list the trip
// form's country picker offers. Two-letter codes are converted.
function toTripCountryCode(value) {
  if (typeof value !== 'string') return null
  const v = value.trim().toUpperCase()
  if (/^[A-Z]{3}$/.test(v) && countries.isValid(v)) return v
  if (/^[A-Z]{2}$/.test(v) && countries.isValid(v)) return countries.alpha2ToAlpha3(v) || null
  return null
}

const isRealDay = (s) =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
  new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s

// planNotes for a trip: undefined (leave as is), null (clear) or text. Returns
// { value } or { error }.
function cleanPlanNotes(value) {
  if (value === undefined) return { value: undefined }
  if (value === null) return { value: null }
  if (typeof value !== 'string') return { error: 'Plan notes must be text' }
  const text = value.replace(/\r\n/g, '\n').trim()
  if (text.length > PLAN_NOTES_MAX) return { error: `Plan notes can be at most ${PLAN_NOTES_MAX} characters (they're ${text.length})` }
  return { value: text || null }
}

// Checks a plan. Input uses camelCase: { name, countryCodes, startDate,
// endDate, itinerary }. Returns { plan } with cleaned values, or { errors }:
// sentences that say what to fix. With requireItinerary false an empty
// itinerary is allowed (the trip form, where plan notes are optional).
function cleanPlan(input, { requireItinerary = true } = {}) {
  const errors = []
  const p = input && typeof input === 'object' ? input : {}

  const name = typeof p.name === 'string' ? p.name.replace(/\s+/g, ' ').trim() : ''
  if (!name) errors.push('Give the trip a name.')
  else if (name.length > NAME_MAX) errors.push(`The name can be at most ${NAME_MAX} characters (it's ${name.length}).`)

  let countryCodes = []
  if (!Array.isArray(p.countryCodes) || p.countryCodes.length === 0) {
    errors.push('Give at least one country code.')
  } else {
    const bad = []
    for (const c of p.countryCodes) {
      const code = toTripCountryCode(c)
      if (!code) bad.push(String(c))
      else if (!countryCodes.includes(code)) countryCodes.push(code)
    }
    if (bad.length) errors.push(`Not ISO 3166-1 alpha-3 country codes: ${bad.join(', ')}. Use codes like JPN or PRT.`)
    if (countryCodes.length > COUNTRIES_MAX) errors.push(`A trip can have at most ${COUNTRIES_MAX} countries.`)
  }

  const startOk = isRealDay(p.startDate)
  const endOk = isRealDay(p.endDate)
  if (!startOk) errors.push('start_date must be a real date like 2027-05-01.')
  if (!endOk) errors.push('end_date must be a real date like 2027-05-14.')
  if (startOk && endOk) {
    const days = Math.round((Date.parse(p.endDate) - Date.parse(p.startDate)) / DAY_MS) + 1
    if (days < 1) errors.push('end_date must be on or after start_date.')
    else if (days > DAYS_MAX) errors.push(`A trip can be at most ${DAYS_MAX} days (this one is ${days}).`)
  }

  const notes = cleanPlanNotes(typeof p.itinerary === 'string' || p.itinerary == null ? (p.itinerary ?? '') : p.itinerary)
  if (notes.error) errors.push(notes.error.replace('Plan notes', 'The itinerary') + '.')
  else if (requireItinerary && !notes.value) errors.push('Include a day-by-day itinerary.')

  if (errors.length) return { errors }
  return {
    plan: { name, countryCodes, startDate: p.startDate, endDate: p.endDate, itinerary: notes.value || '' }
  }
}

// A trip is upcoming until its start date has passed: it starts after today (UTC).
function upcomingWhere(now = new Date()) {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  return { startDate: { gt: today } }
}
const isUpcoming = (trip, now = new Date()) => trip.startDate > upcomingWhere(now).startDate.gt

module.exports = {
  cleanPlan, cleanPlanNotes, toTripCountryCode, upcomingWhere, isUpcoming,
  NAME_MAX, COUNTRIES_MAX, DAYS_MAX, PLAN_NOTES_MAX
}
