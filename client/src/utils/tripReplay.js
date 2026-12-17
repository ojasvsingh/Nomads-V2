// Trip replay: the order and timing of everything the player shows, as plain
// functions (no React, no map library).
//
// buildTimeline(trip) lays the trip out on one clock, in milliseconds.
// stateAt(timeline, t) says exactly what should be on screen at time t:
// the card, the photo, how much of the route is drawn, where the moving dot
// is, and what the camera is doing. The player only advances t and applies
// that state, so pausing freezes everything and seeking is exact.

import { buildRoute, routeGeoJSON, routeBounds } from './tripRoute'
import { distanceKm } from './photoGrouping'

export const TIMING = {
  intro: 3500, //          title card over the whole route
  flyToFirst: 2500, //     overview -> first stop
  travelMin: 2000, //      between stops, scaled by distance…
  travelMax: 5000, //      …up to this
  travelPerKm: 1.2, //     ms per km on top of the base
  travelBase: 1800,
  photo: 3000, //          each photo
  maxPhotos: 5, //         photos shown per memory
  cardMin: 4000, //        shortest a memory card stays up
  readBase: 1500, //       time to take in a card before reading
  readPerWord: 240, //     about 250 words a minute
  readMax: 45000, //       longest a single card stays up
  returnToOverview: 2000, // last stop -> whole route, at the start of the outro
  outro: 5000 //           summary over the whole route
}

const words = (text) => (typeof text === 'string' ? text.trim().split(/\s+/).filter(Boolean).length : 0)

// How long a memory's card stays up: long enough for its photos (about 3s
// each, up to 5) and to read its journal entry.
export function cardDuration(memory, timing = TIMING) {
  const photos = Math.min(validPhotos(memory).length, timing.maxPhotos)
  const read = Math.min(timing.readMax, timing.readBase + words(memory.description) * timing.readPerWord)
  return Math.max(timing.cardMin, photos * timing.photo, read)
}

export function travelDuration(km, timing = TIMING) {
  return Math.max(timing.travelMin, Math.min(timing.travelMax, timing.travelBase + km * timing.travelPerKm))
}

export const validPhotos = (memory) => (Array.isArray(memory?.photos) ? memory.photos.filter(Boolean) : [])

// trip: { name, startDate, endDate, countryCodes, memories } (memories in
// their existing order). reducedMotion: jump between stops instead of
// animating (travel and fly segments take no time).
export function buildTimeline(trip, { reducedMotion = false, timing = TIMING } = {}) {
  const memories = Array.isArray(trip?.memories) ? trip.memories : []
  const route = buildRoute(memories)
  const geojson = routeGeoJSON(route)
  const bounds = routeBounds(route, geojson)
  const legCoords = geojson.features.map((f) => f.geometry.coordinates)

  // Where the camera sits for each stop, in the same unwrapped longitudes as
  // the lines, so following the route across the Pacific never jumps.
  const stopPositions = []
  route.stops.forEach((stop, i) => {
    if (i === 0) {
      const first = legCoords[0]?.[0]
      stopPositions.push(first ? [first[0], first[1]] : [stop.center.lon, stop.center.lat])
    } else {
      const legIndex = route.legs.findIndex((l) => l.to === stop)
      stopPositions.push(legIndex >= 0 ? legCoords[legIndex].at(-1).slice() : stopPositions[i - 1].slice())
    }
  })
  const stopOfMemory = new Map()
  route.stops.forEach((stop, i) => stop.memories.forEach((m) => stopOfMemory.set(m.id, i)))

  const segments = []
  const chapters = [] // one per memory: { memoryIndex, start, end }
  let t = 0
  const push = (seg) => {
    segments.push({ ...seg, start: t })
    t += seg.duration
  }

  push({ kind: 'intro', duration: timing.intro, camera: { mode: 'overview' } })

  let currentStop = null // index into route.stops where the camera is
  memories.forEach((memory, memoryIndex) => {
    const chapterStart = t
    const stopIndex = stopOfMemory.has(memory.id) ? stopOfMemory.get(memory.id) : null

    if (stopIndex !== null && stopIndex !== currentStop) {
      if (currentStop === null) {
        push({ kind: 'fly', duration: reducedMotion ? 0 : timing.flyToFirst, memoryIndex, camera: { mode: 'fly', toStop: stopIndex } })
      } else {
        const legIndex = route.legs.findIndex((l) => l.from === route.stops[currentStop] && l.to === route.stops[stopIndex])
        if (legIndex >= 0) {
          const km = distanceKm(route.stops[currentStop].center, route.stops[stopIndex].center)
          push({ kind: 'travel', duration: reducedMotion ? 0 : travelDuration(km, timing), memoryIndex, legIndex, camera: { mode: 'travel', legIndex, fromStop: currentStop, toStop: stopIndex } })
        }
      }
      currentStop = stopIndex
    }

    push({
      kind: 'card',
      duration: cardDuration(memory, timing),
      memoryIndex,
      photoCount: Math.min(validPhotos(memory).length, timing.maxPhotos),
      // Memories without a location keep the camera where it is.
      camera: currentStop === null ? { mode: 'overview' } : { mode: 'stop', stop: currentStop }
    })
    chapters.push({ memoryIndex, start: chapterStart, end: t })
  })

  push({
    kind: 'outro',
    duration: timing.outro + (reducedMotion || currentStop === null ? 0 : timing.returnToOverview),
    returnDuration: reducedMotion || currentStop === null ? 0 : timing.returnToOverview,
    camera: { mode: 'return', fromStop: currentStop }
  })

  // When each leg finishes drawing (a leg drawn in no time counts as soon as
  // its segment starts).
  const legDrawnAt = route.legs.map(() => Infinity)
  for (const seg of segments) {
    if (seg.kind === 'travel') legDrawnAt[seg.legIndex] = seg.start + seg.duration
  }

  // Progress bar pieces: the intro, one per memory, and the summary.
  const introEnd = chapters.length ? chapters[0].start : segments[0].duration
  const pieces = [
    { kind: 'intro', start: 0, end: introEnd, label: 'Introduction' },
    ...chapters.map((c, i) => ({ kind: 'memory', start: c.start, end: c.end, label: `Memory ${i + 1}: ${memories[c.memoryIndex].title}` })),
    { kind: 'outro', start: chapters.length ? chapters[chapters.length - 1].end : introEnd, end: t, label: 'Summary' }
  ]

  return {
    trip,
    memories,
    route,
    pieces,
    bounds,
    legCoords,
    stopPositions,
    segments,
    chapters,
    legDrawnAt,
    total: t,
    reducedMotion,
    summary: tripSummary(trip, route)
  }
}

export function tripSummary(trip, route = buildRoute(trip?.memories || [])) {
  const memories = trip?.memories || []
  const day = 24 * 60 * 60 * 1000
  const start = Date.parse(trip?.startDate)
  const end = Date.parse(trip?.endDate)
  const days = Number.isFinite(start) && Number.isFinite(end) ? Math.max(1, Math.round((end - start) / day) + 1) : null
  const countries = new Set([...(trip?.countryCodes || []), ...memories.map((m) => m.countryCode).filter(Boolean)])
  return {
    days,
    stops: route.stops.length,
    countries: countries.size,
    photos: memories.reduce((n, m) => n + validPhotos(m).length, 0),
    memories: memories.length
  }
}

// ---------- state at a moment ----------

const clamp01 = (x) => Math.max(0, Math.min(1, x))
export const easeInOut = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2)

// Index of the segment playing at time t (the last one at or after the end).
export function segmentIndexAt(timeline, t) {
  const segs = timeline.segments
  let lo = 0
  let hi = segs.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (segs[mid].start <= t) lo = mid
    else hi = mid - 1
  }
  // Zero-length segments (reduced motion) are passed straight through.
  while (lo < segs.length - 1 && segs[lo].duration === 0) lo++
  return lo
}

// The point a fraction p of the way along a line, and the line up to it.
export function partialLine(coords, p) {
  if (coords.length === 0) return { point: null, coords: [] }
  const f = clamp01(p) * (coords.length - 1)
  const i = Math.floor(f)
  if (i >= coords.length - 1) return { point: coords.at(-1), coords }
  const a = coords[i]
  const b = coords[i + 1]
  const point = [a[0] + (b[0] - a[0]) * (f - i), a[1] + (b[1] - a[1]) * (f - i)]
  return { point, coords: [...coords.slice(0, i + 1), point] }
}

// Everything that should be on screen at time t.
export function stateAt(timeline, t) {
  const time = Math.max(0, Math.min(t, timeline.total))
  const index = segmentIndexAt(timeline, time)
  const seg = timeline.segments[index]
  const local = time - seg.start
  const p = seg.duration > 0 ? clamp01(local / seg.duration) : 1

  // Lines: every leg finished by now, plus the part of the current one.
  const drawn = []
  let dot = null
  timeline.legDrawnAt.forEach((at, i) => {
    if (at <= time && !(seg.kind === 'travel' && seg.legIndex === i && p < 1)) drawn.push(timeline.legCoords[i])
  })
  if (seg.kind === 'travel' && p < 1) {
    const part = partialLine(timeline.legCoords[seg.legIndex], easeInOut(p))
    if (part.coords.length > 1) drawn.push(part.coords)
    dot = part.point
  }

  let card
  if (seg.kind === 'intro') card = { kind: 'intro' }
  else if (seg.kind === 'outro') card = { kind: 'outro', ended: time >= timeline.total }
  else if (seg.kind === 'card') {
    const photoIndex = seg.photoCount > 0 ? Math.min(seg.photoCount - 1, Math.floor(p * seg.photoCount)) : null
    card = { kind: 'memory', memoryIndex: seg.memoryIndex, photoIndex }
  } else {
    // Travelling to a memory: keep showing where we came from until we arrive,
    // so the card doesn't change mid-flight.
    const prev = previousCard(timeline, index)
    card = prev ?? { kind: 'intro' }
  }

  // Stops reached so far (for highlighting pins).
  const reached = new Set()
  for (const s of timeline.segments) {
    if (s.start > time) break
    if (s.kind === 'card' && s.camera.mode === 'stop') reached.add(s.camera.stop)
  }
  const currentStop = seg.kind === 'card' && seg.camera.mode === 'stop' ? seg.camera.stop
    : seg.kind === 'travel' && p >= 1 ? seg.camera.toStop : null

  const state = {
    time,
    segmentIndex: index,
    segment: seg,
    progress: p,
    chapterIndex: chapterIndexAt(timeline, time),
    card,
    drawn,
    dot,
    reachedStops: reached,
    currentStop,
    ended: time >= timeline.total
  }
  state.preload = photosToPreload(timeline, state)
  return state
}

function previousCard(timeline, index) {
  for (let i = index - 1; i >= 0; i--) {
    const s = timeline.segments[i]
    if (s.kind === 'card') return { kind: 'memory', memoryIndex: s.memoryIndex, photoIndex: s.photoCount > 0 ? s.photoCount - 1 : null }
    if (s.kind === 'intro') return { kind: 'intro' }
  }
  return null
}

// Which memory chapter is playing (-1 during the intro, chapters.length in the outro).
export function chapterIndexAt(timeline, t) {
  const { chapters } = timeline
  if (chapters.length === 0 || t < chapters[0].start) return -1
  for (let i = chapters.length - 1; i >= 0; i--) if (t >= chapters[i].start) return t >= chapters[i].end ? (i === chapters.length - 1 ? chapters.length : i) : i
  return -1
}

// Seek targets for the previous/next memory buttons. "Previous" restarts the
// current memory if it's been playing for a couple of seconds, like a music
// player; otherwise it goes to the one before.
export function nextChapterTime(timeline, t) {
  const next = timeline.chapters.find((c) => c.start > t + 1)
  return next ? next.start : timeline.total
}

export function previousChapterTime(timeline, t, restartAfter = 2000) {
  const i = chapterIndexAt(timeline, t)
  const { chapters } = timeline
  if (i >= chapters.length) return chapters.length ? chapters[chapters.length - 1].start : 0
  if (i < 0) return 0
  if (t - chapters[i].start > restartAfter) return chapters[i].start
  return i > 0 ? chapters[i - 1].start : 0
}

// ---------- camera ----------

// Where the camera should be: { center: [lon, lat], zoom }.
// view: { overview: { center, zoom }, stopZoom, legZooms: [zoom per leg] },
// measured from the real map (so it fits the screen) by the player.
export function cameraAt(timeline, state, view) {
  const seg = state.segment
  const p = state.progress
  const stopCam = (i) => ({ center: timeline.stopPositions[i], zoom: view.stopZoom })
  const lerpCam = (a, b, x) => ({
    center: [a.center[0] + (b.center[0] - a.center[0]) * x, a.center[1] + (b.center[1] - a.center[1]) * x],
    zoom: a.zoom + (b.zoom - a.zoom) * x
  })

  switch (seg.camera.mode) {
    case 'overview':
      return view.overview
    case 'stop':
      return stopCam(seg.camera.stop)
    case 'fly':
      return lerpCam(view.overview, stopCam(seg.camera.toStop), easeInOut(p))
    case 'travel': {
      // Follow the dot, pulling out mid-way so both ends stay in view.
      const { point } = partialLine(timeline.legCoords[seg.legIndex], easeInOut(p))
      const out = Math.min(view.stopZoom, view.legZooms[seg.legIndex] ?? view.stopZoom)
      const zoom = view.stopZoom + (out - view.stopZoom) * Math.sin(Math.PI * p)
      return { center: point, zoom }
    }
    case 'return': {
      if (seg.camera.fromStop === null || !seg.returnDuration) return view.overview
      const x = clamp01((state.time - seg.start) / seg.returnDuration)
      return lerpCam(stopCam(seg.camera.fromStop), view.overview, easeInOut(x))
    }
    default:
      return view.overview
  }
}

// Photo URLs worth loading now: the rest of the current memory's photos,
// then the first photos of the memories coming up, until `ahead` more are
// queued (memories without photos are skipped over, up to `maxMemories`).
export function photosToPreload(timeline, state, { ahead = 4, maxMemories = 6, timing = TIMING } = {}) {
  const memories = timeline.memories
  const current = state.card.kind === 'memory' ? state.card.memoryIndex : state.chapterIndex
  const from = Math.max(0, Math.min(current ?? 0, memories.length))
  const urls = from < memories.length ? validPhotos(memories[from]).slice(0, timing.maxPhotos) : []
  let queued = 0
  for (let i = from + 1; i < Math.min(memories.length, from + 1 + maxMemories) && queued < ahead; i++) {
    for (const url of validPhotos(memories[i]).slice(0, 2)) {
      if (queued >= ahead) break
      urls.push(url)
      queued++
    }
  }
  return urls
}
