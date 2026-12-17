// A hand-made memory's place and time, from its photos or a place search.
// Plain functions, no React.

import { distanceKm, roundCoords, SAME_PLACE_KM } from './photoGrouping'
import { alpha2ToAlpha3, getCountryName } from './countries'

// The place most of the photos were taken at: located photos are grouped
// (within 25 km of a group's centre) and the biggest group wins; on a tie,
// the group with the earliest photo. Returns rounded { lat, lon } or null.
// metas: [{ takenAt, location }] as from readPhotoMetadata().
export function mainPhotoPlace(metas) {
  const groups = []
  for (const m of metas) {
    if (!m?.location) continue
    let g = groups.find((x) => distanceKm(x.center, m.location) <= SAME_PLACE_KM)
    if (!g) {
      g = { center: { ...m.location }, count: 0, earliest: Infinity }
      groups.push(g)
    }
    g.count++
    g.center = {
      lat: g.center.lat + (m.location.lat - g.center.lat) / g.count,
      lon: g.center.lon + (m.location.lon - g.center.lon) / g.count
    }
    g.earliest = Math.min(g.earliest, m.takenAt?.naive ?? Infinity)
  }
  if (groups.length === 0) return null
  groups.sort((a, b) => b.count - a.count || a.earliest - b.earliest)
  return roundCoords(groups[0].center)
}

// The earliest photo's date and time: { date: 'YYYY-MM-DD', time: 'HH:MM' }
// or null. Dates in the future (wrong camera clock) are ignored.
export function earliestPhotoMoment(metas, today) {
  let best = null
  for (const m of metas) {
    const t = m?.takenAt
    if (!t || (today && t.day > today)) continue
    if (!best || t.naive < best.naive) best = t
  }
  return best ? { date: best.day, time: best.time } : null
}

// A memory place: { latitude, longitude, city, countryCode (3-letter or
// null), country }. latitude/longitude are already rounded to 2 decimals.

// From POST /api/places/reverse (result may be null if the lookup failed:
// the place is kept with its coordinates only).
export function placeFromReverse(coords, result) {
  const countryCode = alpha2ToAlpha3(result?.countryCode) || null
  return {
    latitude: coords.lat,
    longitude: coords.lon,
    city: result?.city || null,
    countryCode,
    country: countryCode ? getCountryName(countryCode) : result?.country || null
  }
}

// From POST /api/places/search.
export function placeFromSearch(result) {
  const countryCode = alpha2ToAlpha3(result.countryCode) || null
  return {
    latitude: result.lat,
    longitude: result.lon,
    city: result.city || result.name || null,
    countryCode,
    country: countryCode ? getCountryName(countryCode) : result.country || null
  }
}

// A search result's label, e.g. "Sintra · Lisbon, Portugal".
export function searchResultLabel(r) {
  const where = [r.city && r.city !== r.name ? r.city : null, r.country].filter(Boolean).join(', ')
  return [r.name, where].filter(Boolean).join(' · ')
}
