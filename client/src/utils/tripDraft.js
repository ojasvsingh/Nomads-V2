// An editable trip draft built from grouped photos. Plain functions, no React.
// Every function returns a new draft and never mutates its input.
//
// draft = {
//   trip: { name, countryCodes, startDate, endDate, isPublic, edited: { name, countryCodes, startDate, endDate, isPublic } },
//   memories: [{ id, title, countryCode, date, description, placeKey, photoIds,
//                edited: { title, countryCode, date, description } }],
//   photos:   { [photoId]: { id, file, name, url, takenAt, location, locationGuessed } },
//   unsorted: [photoId],   // photos not in any memory; left out of the trip
//   nextId:   number
// }
//
// "edited" flags record what the user changed by hand. Values that aren't
// edited are filled in automatically (from place names, or from the
// memories for the trip fields) and kept up to date; edited ones are never
// overwritten.

import { placeKey } from './photoGrouping'
import { alpha2ToAlpha3, getCountryName } from './countries'

export const NEW_MEMORY = 'new'
export const UNSORTED = 'unsorted'

const MEMORY_FIELDS = ['title', 'countryCode', 'date', 'description']
const TRIP_FIELDS = ['name', 'countryCodes', 'startDate', 'endDate', 'isPublic']

const noneEdited = (fields) => Object.fromEntries(fields.map((f) => [f, false]))

// ---------- building ----------

// groups / unsorted: output of groupPhotos(). Photos keep every field they
// came with (file, takenAt, location, ...).
export function createDraft(groups, unsorted) {
  const photos = {}
  const add = (p) => { photos[p.id] = { ...p, locationGuessed: Boolean(p.locationGuessed) } }
  groups.forEach((g) => g.photos.forEach(add))
  unsorted.forEach((p) => add({ ...p, locationGuessed: false }))

  let nextId = 1
  const memories = groups.map((g) => ({
    id: `m${nextId++}`,
    title: '',
    countryCode: '',
    date: g.day,
    description: '',
    placeKey: g.center ? placeKey(g.center) : null,
    photoIds: g.photos.map((p) => p.id),
    edited: noneEdited(MEMORY_FIELDS)
  }))

  return deriveTrip({
    trip: { name: '', countryCodes: [], startDate: '', endDate: '', isPublic: false, edited: noneEdited(TRIP_FIELDS) },
    memories,
    photos,
    unsorted: unsorted.map((p) => p.id),
    nextId
  })
}

// ---------- place names ----------

// places: { [placeKey]: { status, place: { city, country, countryCode } } }
// Fills empty, unedited titles and countries from place names that have
// arrived, then refreshes the trip's automatic fields.
export function applyPlaces(draft, places) {
  let changed = false
  const memories = draft.memories.map((m) => {
    const found = m.placeKey && places[m.placeKey]?.status === 'done' ? places[m.placeKey].place : null
    if (!found) return m
    const next = { ...m }
    const alpha3 = alpha2ToAlpha3(found.countryCode)
    if (!m.edited.countryCode && !m.countryCode && alpha3) next.countryCode = alpha3
    const city = found.city || (alpha3 ? getCountryName(alpha3) : found.country)
    if (!m.edited.title && !m.title && city) next.title = city
    if (next.title !== m.title || next.countryCode !== m.countryCode) {
      changed = true
      return next
    }
    return m
  })
  return changed ? deriveTrip({ ...draft, memories }) : draft
}

// ---------- trip fields ----------

// "Argentina", "Argentina & Uruguay", "Chile, Argentina & Uruguay",
// "Chile, Argentina, Uruguay & 2 more"
export function tripNameFor(countryCodes) {
  const names = countryCodes.map(getCountryName)
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`
  return `${names.slice(0, 3).join(', ')} & ${names.length - 3} more`
}

// Refreshes every trip field the user hasn't edited, from the memories.
export function deriveTrip(draft) {
  const t = draft.trip
  const byDate = [...draft.memories].filter((m) => m.date).sort((a, b) => a.date.localeCompare(b.date))
  const codes = [...new Set(byDate.map((m) => m.countryCode).concat(draft.memories.map((m) => m.countryCode)).filter(Boolean))]

  const countryCodes = t.edited.countryCodes ? t.countryCodes : codes
  const trip = {
    ...t,
    countryCodes,
    name: t.edited.name ? t.name : tripNameFor(countryCodes),
    startDate: t.edited.startDate ? t.startDate : byDate[0]?.date || '',
    endDate: t.edited.endDate ? t.endDate : byDate[byDate.length - 1]?.date || ''
  }
  return { ...draft, trip }
}

export function updateTrip(draft, field, value) {
  if (!TRIP_FIELDS.includes(field)) throw new Error(`Unknown trip field: ${field}`)
  return deriveTrip({
    ...draft,
    trip: { ...draft.trip, [field]: value, edited: { ...draft.trip.edited, [field]: true } }
  })
}

// ---------- memories ----------

export function updateMemory(draft, memoryId, field, value) {
  if (!MEMORY_FIELDS.includes(field)) throw new Error(`Unknown memory field: ${field}`)
  const memories = draft.memories.map((m) =>
    m.id === memoryId ? { ...m, [field]: value, edited: { ...m.edited, [field]: true } } : m
  )
  return deriveTrip({ ...draft, memories })
}

// Deletes a memory; its photos go to Unsorted.
export function deleteMemory(draft, memoryId) {
  const memory = draft.memories.find((m) => m.id === memoryId)
  if (!memory) return draft
  const photos = { ...draft.photos }
  memory.photoIds.forEach((id) => { photos[id] = { ...photos[id], locationGuessed: false } })
  return deriveTrip({
    ...draft,
    photos,
    memories: draft.memories.filter((m) => m.id !== memoryId),
    unsorted: [...draft.unsorted, ...memory.photoIds]
  })
}

export const isMemoryEdited = (memory) => MEMORY_FIELDS.some((f) => memory.edited[f])

// ---------- photos ----------

// Where a photo is: a memory id, UNSORTED, or null if it's been removed.
export function locatePhoto(draft, photoId) {
  if (draft.unsorted.includes(photoId)) return UNSORTED
  return draft.memories.find((m) => m.photoIds.includes(photoId))?.id ?? null
}

// Moves a photo to a memory id, NEW_MEMORY or UNSORTED. Moving clears the
// "location guessed" label. A memory left with no photos is removed if
// nothing in it was edited.
export function movePhoto(draft, photoId, target) {
  const from = locatePhoto(draft, photoId)
  if (from === null || from === target) return draft

  let next = detach(draft, photoId)
  const photos = { ...next.photos, [photoId]: { ...next.photos[photoId], locationGuessed: false } }
  next = { ...next, photos }
  const photo = photos[photoId]

  if (target === UNSORTED) {
    next = { ...next, unsorted: [...next.unsorted, photoId] }
  } else if (target === NEW_MEMORY) {
    const memory = {
      id: `m${next.nextId}`,
      title: '',
      countryCode: '',
      date: photo.takenAt?.day || '',
      description: '',
      placeKey: photo.location ? placeKey(photo.location) : null,
      photoIds: [photoId],
      edited: noneEdited(MEMORY_FIELDS)
    }
    next = { ...next, nextId: next.nextId + 1, memories: insertByDate(next.memories, memory, next.photos) }
  } else {
    next = {
      ...next,
      memories: next.memories.map((m) =>
        m.id === target ? { ...m, photoIds: sortPhotoIds([...m.photoIds, photoId], next.photos) } : m
      )
    }
  }
  return deriveTrip(dropEmptyUnedited(next, from))
}

// Removes a photo from the draft completely.
export function removePhoto(draft, photoId) {
  const from = locatePhoto(draft, photoId)
  if (from === null) return draft
  const next = detach(draft, photoId)
  const photos = { ...next.photos }
  delete photos[photoId]
  return deriveTrip(dropEmptyUnedited({ ...next, photos }, from))
}

function detach(draft, photoId) {
  return {
    ...draft,
    unsorted: draft.unsorted.filter((id) => id !== photoId),
    memories: draft.memories.map((m) =>
      m.photoIds.includes(photoId) ? { ...m, photoIds: m.photoIds.filter((id) => id !== photoId) } : m
    )
  }
}

function dropEmptyUnedited(draft, memoryId) {
  const m = draft.memories.find((x) => x.id === memoryId)
  if (!m || m.photoIds.length > 0 || isMemoryEdited(m)) return draft
  return { ...draft, memories: draft.memories.filter((x) => x.id !== memoryId) }
}

const photoTime = (photo) => photo?.takenAt?.naive ?? Infinity

function sortPhotoIds(ids, photos) {
  return [...ids].sort((a, b) => photoTime(photos[a]) - photoTime(photos[b]))
}

// Inserts before the first memory with a later date; undated ones go last.
function insertByDate(memories, memory, photos) {
  if (!memory.date) return [...memories, memory]
  const time = photoTime(photos[memory.photoIds[0]])
  const i = memories.findIndex((m) => {
    if (!m.date) return true
    if (m.date !== memory.date) return m.date > memory.date
    return photoTime(photos[m.photoIds[0]]) > time
  })
  return i === -1 ? [...memories, memory] : [...memories.slice(0, i), memory, ...memories.slice(i)]
}

// ---------- checks ----------

// Returns [{ memoryId | null, field, message }] of everything that must be
// fixed before saving. today: 'YYYY-MM-DD' in the user's own calendar.
export function findIssues(draft, today) {
  const issues = []
  const t = draft.trip
  const tripIssue = (field, message) => issues.push({ memoryId: null, field, message })

  if (!t.name.trim()) tripIssue('name', 'The trip needs a name.')
  if (t.countryCodes.length === 0) tripIssue('countryCodes', 'The trip needs at least one country.')
  if (!t.startDate) tripIssue('startDate', 'The trip needs a start date.')
  if (!t.endDate) tripIssue('endDate', 'The trip needs an end date.')
  if (t.startDate && t.endDate && t.endDate < t.startDate) tripIssue('endDate', 'The trip ends before it starts.')
  if (t.startDate && t.startDate > today) tripIssue('startDate', 'The trip starts in the future.')
  if (draft.memories.length === 0) tripIssue(null, 'Add at least one memory. Move photos out of Unsorted to make one.')

  draft.memories.forEach((m, i) => {
    const label = m.title.trim() || `Memory ${i + 1}`
    const add = (field, message) => issues.push({ memoryId: m.id, field, message: `${label}: ${message}` })
    if (!m.title.trim()) add('title', 'needs a title.')
    if (!m.countryCode) add('countryCode', 'needs a country.')
    if (!m.date) add('date', 'needs a date.')
    else {
      if (m.date > today) add('date', 'the date is in the future.')
      if (t.startDate && t.endDate && t.endDate >= t.startDate && (m.date < t.startDate || m.date > t.endDate))
        add('date', 'the date is outside the trip dates.')
    }
  })
  return issues
}

// Photos that will be saved with the trip (everything not in Unsorted).
export const photosInTrip = (draft) => draft.memories.reduce((n, m) => n + m.photoIds.length, 0)

// ---------- saving ----------

// Builds the POST /api/trips/import body. Unsorted photos are left out.
// filenames: Map of photoId -> uploaded filename. places: as in applyPlaces.
// makeMemoriesPublic: the user's answer when a public trip is saved; the
// memories are created public only if the trip is public too.
// Each memory keeps its place (rounded to 2 decimals) and city, unless the
// user picked a different country than the place is in. startTime is the
// local time of its first photo that has one.
export function buildImportPayload(draft, places, filenames, makeMemoriesPublic = false) {
  const t = draft.trip
  return {
    name: t.name.trim(),
    countryCodes: t.countryCodes,
    startDate: t.startDate,
    endDate: t.endDate,
    isPublic: t.isPublic === true,
    makeMemoriesPublic: t.isPublic === true && makeMemoriesPublic === true,
    memories: draft.memories.map((m) => {
      const photos = m.photoIds.map((id) => {
        const name = filenames.get(id)
        if (!name) throw new Error(`Photo ${id} hasn't been uploaded`)
        return name
      })
      const firstTimed = m.photoIds.map((id) => draft.photos[id]).find((p) => p?.takenAt)
      return {
        title: m.title.trim(),
        description: m.description.trim(),
        country: getCountryName(m.countryCode),
        countryCode: m.countryCode,
        visitedAt: m.date,
        startTime: firstTimed ? firstTimed.takenAt.time : null,
        photos,
        ...placeFields(m, places)
      }
    })
  }
}

function placeFields(memory, places) {
  if (!memory.placeKey) return {}
  const [latitude, longitude] = memory.placeKey.split(',').map(Number) // already rounded to 2 decimals
  const found = places[memory.placeKey]?.status === 'done' ? places[memory.placeKey].place : null
  const placeCountry = found ? alpha2ToAlpha3(found.countryCode) : null
  if (placeCountry && placeCountry !== memory.countryCode) return {} // user chose another country
  return { latitude, longitude, city: placeCountry ? found.city || null : null }
}
