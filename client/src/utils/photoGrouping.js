// Grouping photos into trip stops, by day and then by place.
// Plain functions, no React, no browser APIs.
//
// Times are the camera's own local wall-clock time, kept exactly as stored in
// EXIF ("2024:06:01 14:03:22"). Nothing here converts time zones: "naive"
// timestamps below are just that wall-clock time written as a number so two
// photos can be compared and subtracted.

export const SAME_PLACE_KM = 25
export const GUESS_WINDOW_HOURS = 6

// "YYYY:MM:DD HH:MM:SS" (EXIF) or "YYYY-MM-DDTHH:MM:SS" (XMP), optionally with
// fractional seconds or an offset, which is ignored on purpose.
const DATE_RE = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/

// Parses an EXIF date string without touching time zones.
// Returns { day: 'YYYY-MM-DD', time: 'HH:MM', naive: number } or null.
export function parseExifDate(value) {
  if (typeof value !== 'string') return null
  const m = value.trim().match(DATE_RE)
  if (!m) return null
  const [, y, mo, d, h, mi, s = '00'] = m
  const nums = [y, mo, d, h, mi, s].map(Number)
  const [Y, M, D, H, MI, S] = nums
  if (Y < 1900 || M < 1 || M > 12 || D < 1 || D > 31 || H > 23 || MI > 59 || S > 59) return null
  return {
    day: `${y}-${mo}-${d}`,
    time: `${h}:${mi}`,
    // Wall-clock time as a sortable number (Date.UTC is only arithmetic here).
    naive: Date.UTC(Y, M - 1, D, H, MI, S)
  }
}

// Picks the capture date from raw exifr output (parsed with reviveValues: false).
// Only capture dates are used, never the file's modified date.
export function pickTakenAt(exif) {
  if (!exif) return null
  return parseExifDate(exif.DateTimeOriginal) || parseExifDate(exif.CreateDate) || null
}

// Picks GPS from exifr output. (0, 0) is treated as missing, since cameras
// write it when they have no fix.
export function pickLocation(exif) {
  const lat = exif?.latitude
  const lon = exif?.longitude
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  if (lat === 0 && lon === 0) return null
  return { lat, lon }
}

// Great-circle distance in km.
export function distanceKm(a, b) {
  const R = 6371
  const toRad = (deg) => (deg * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

// Groups photos.
//
// Input: an array of photos, each { id, takenAt, location, ...anything else },
// where takenAt is parseExifDate() output or null and location is
// { lat, lon } or null. Extra fields are passed through untouched.
//
// Output: {
//   groups:   [{ id, day, center, placeKnown, photos, startTime, endTime }],
//             in date order; photos carry locationGuessed: true when their
//             place was borrowed from a nearby-in-time photo
//   unsorted: photos with no date
// }
export function groupPhotos(photos) {
  const unsorted = []
  const byDay = new Map()

  for (const photo of photos) {
    if (!photo.takenAt) {
      unsorted.push(photo)
      continue
    }
    if (!byDay.has(photo.takenAt.day)) byDay.set(photo.takenAt.day, [])
    byDay.get(photo.takenAt.day).push(photo)
  }

  const groups = []
  for (const [day, dayPhotos] of byDay) {
    dayPhotos.sort(byTime)
    groups.push(...groupDay(day, dayPhotos))
  }

  groups.sort((a, b) => a.photos[0].takenAt.naive - b.photos[0].takenAt.naive)
  return { groups, unsorted }
}

// One day's photos (already in time order) -> place groups.
function groupDay(day, photos) {
  const located = photos.filter((p) => p.location)
  const unlocated = photos.filter((p) => !p.location)

  // Located photos: join the first place whose centre is within SAME_PLACE_KM,
  // otherwise start a new place. Comparing to the running centre (not the
  // last photo) stops a slow drive from chaining one place into the next.
  const places = []
  const placeOf = new Map()
  for (const photo of located) {
    let place = places.find((pl) => distanceKm(pl.center, photo.location) <= SAME_PLACE_KM)
    if (!place) {
      place = { sumLat: 0, sumLon: 0, center: photo.location, photos: [] }
      places.push(place)
    }
    place.photos.push({ ...photo, locationGuessed: false })
    place.sumLat += photo.location.lat
    place.sumLon += photo.location.lon
    place.center = { lat: place.sumLat / place.photos.length, lon: place.sumLon / place.photos.length }
    placeOf.set(photo.id, place)
  }

  // Dated but no GPS: borrow the place of the closest located photo in time,
  // if it's within GUESS_WINDOW_HOURS (same day is guaranteed here).
  const windowMs = GUESS_WINDOW_HOURS * 60 * 60 * 1000
  const unknown = []
  for (const photo of unlocated) {
    let nearest = null
    let best = Infinity
    for (const other of located) {
      const gap = Math.abs(other.takenAt.naive - photo.takenAt.naive)
      if (gap < best) {
        best = gap
        nearest = other
      }
    }
    if (nearest && best <= windowMs) {
      placeOf.get(nearest.id).photos.push({ ...photo, locationGuessed: true })
    } else {
      unknown.push({ ...photo, locationGuessed: false })
    }
  }

  const result = places.map((place, i) => finishGroup(`${day}-place-${i}`, day, place.photos, place.center))
  if (unknown.length) result.push(finishGroup(`${day}-unknown`, day, unknown, null))
  return result
}

function finishGroup(id, day, photos, center) {
  photos.sort(byTime)
  return {
    id,
    day,
    center,
    placeKnown: Boolean(center),
    photos,
    startTime: photos[0].takenAt.time,
    endTime: photos[photos.length - 1].takenAt.time
  }
}

function byTime(a, b) {
  return a.takenAt.naive - b.takenAt.naive
}

// "38.72°N, 9.14°W"
export function formatCoords({ lat, lon }, decimals = 2) {
  const ns = lat >= 0 ? 'N' : 'S'
  const ew = lon >= 0 ? 'E' : 'W'
  return `${Math.abs(lat).toFixed(decimals)}°${ns}, ${Math.abs(lon).toFixed(decimals)}°${ew}`
}

// Rounds to 2 decimals (about 1 km), the precision used for place lookups so
// exact photo locations are never sent anywhere.
export function roundCoords({ lat, lon }) {
  return { lat: Math.round(lat * 100) / 100 + 0, lon: Math.round(lon * 100) / 100 + 0 }
}

// Stable key for a place lookup, e.g. "38.72,-9.14".
export function placeKey(coords) {
  const r = roundCoords(coords)
  return `${r.lat.toFixed(2)},${r.lon.toFixed(2)}`
}
