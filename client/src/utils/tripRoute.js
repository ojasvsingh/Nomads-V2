// Turning a trip's memories into a route: stops in visit order, map pins,
// and curved lines between them. Plain functions, no React, no map library.

import { distanceKm } from './photoGrouping'

export const SAME_PLACE_KM = 25

const hasLocation = (m) =>
  Number.isFinite(m?.latitude) && Number.isFinite(m?.longitude) &&
  Math.abs(m.latitude) <= 90 && Math.abs(m.longitude) <= 180

// memories: the trip's memories in their existing order (date, start time, id).
// Returns {
//   stops:     [{ number, pinId, center: { lat, lon }, memories, startDate, endDate, label }]
//   pins:      [{ id, lat, lon, numbers: [1, 3], stops: [stop, ...] }]
//   legs:      [{ from: stop, to: stop }]   consecutive stops on different pins
//   unlocated: memories with no latitude/longitude
// }
export function buildRoute(memories) {
  const list = Array.isArray(memories) ? memories : []
  const unlocated = list.filter((m) => !hasLocation(m))

  // Back-to-back memories within SAME_PLACE_KM of the current stop's centre
  // are one stop. Going somewhere else and coming back starts a new stop.
  const stops = []
  for (const m of list.filter(hasLocation)) {
    const here = { lat: m.latitude, lon: m.longitude }
    const current = stops[stops.length - 1]
    if (current && distanceKm(current.center, here) <= SAME_PLACE_KM) {
      current.memories.push(m)
      const n = current.memories.length
      current.center = {
        lat: current.center.lat + (here.lat - current.center.lat) / n,
        lon: current.center.lon + (here.lon - current.center.lon) / n
      }
    } else {
      stops.push({ center: here, memories: [m] })
    }
  }

  // Stops at the same place share one pin, numbered by every visit.
  const pins = []
  stops.forEach((stop, i) => {
    stop.number = i + 1
    let pin = pins.find((p) => distanceKm(p, stop.center) <= SAME_PLACE_KM)
    if (!pin) {
      pin = { id: `pin-${pins.length + 1}`, lat: stop.center.lat, lon: stop.center.lon, numbers: [], stops: [] }
      pins.push(pin)
    }
    pin.numbers.push(stop.number)
    pin.stops.push(stop)
    stop.pinId = pin.id

    const dates = stop.memories.map((m) => m.visitedAt).filter(Boolean).sort()
    stop.startDate = dates[0] || null
    stop.endDate = dates[dates.length - 1] || null
    stop.label = stop.memories.map((m) => m.city).find(Boolean) || stop.memories[0].country || 'Unknown place'
  })

  const legs = []
  for (let i = 1; i < stops.length; i++) {
    if (stops[i].pinId !== stops[i - 1].pinId) legs.push({ from: stops[i - 1], to: stops[i] })
  }

  return { stops, pins, legs, unlocated }
}

// Longitude of `lon`, moved by whole turns so it's as close as possible to
// `ref`. Lines then cross the antimeridian (e.g. the Pacific) the short way.
export function nearestLongitude(lon, ref) {
  let out = lon
  while (out - ref > 180) out -= 360
  while (out - ref < -180) out += 360
  return out
}

// A curved line from a to b ({ lat, lon }), as [[lon, lat], ...]. It always
// bends to the right of the direction of travel, so A→B and B→A are two
// separate arcs. b's longitude is taken the short way round.
export function curvedLine(a, b, { bend = 0.18, segments = 48 } = {}) {
  const x0 = a.lon
  const y0 = a.lat
  const x1 = nearestLongitude(b.lon, a.lon)
  const y1 = b.lat
  const dx = x1 - x0
  const dy = y1 - y0
  // Control point: midpoint pushed sideways (right of travel) by bend × length.
  const cx = (x0 + x1) / 2 + dy * bend
  const cy = (y0 + y1) / 2 - dx * bend
  const points = []
  for (let i = 0; i <= segments; i++) {
    const t = i / segments
    const u = 1 - t
    const lon = u * u * x0 + 2 * u * t * cx + t * t * x1
    const lat = u * u * y0 + 2 * u * t * cy + t * t * y1
    points.push([lon, Math.max(-85, Math.min(85, lat))])
  }
  return points
}

// Lines for every leg, as GeoJSON. Each leg starts where the previous one
// ended (in unwrapped longitude), so a route that crosses the Pacific stays
// continuous instead of jumping across the whole map.
export function routeGeoJSON(route) {
  const features = []
  let lastLon = null
  for (const [i, leg] of route.legs.entries()) {
    const fromPin = pinOf(route, leg.from)
    const toPin = pinOf(route, leg.to)
    const startLon = lastLon === null ? fromPin.lon : nearestLongitude(fromPin.lon, lastLon)
    const coords = curvedLine({ lat: fromPin.lat, lon: startLon }, toPin)
    lastLon = coords[coords.length - 1][0]
    features.push({
      type: 'Feature',
      properties: { leg: i + 1, from: leg.from.number, to: leg.to.number },
      geometry: { type: 'LineString', coordinates: coords }
    })
  }
  return { type: 'FeatureCollection', features }
}

// Bounds covering every pin and line: [[west, south], [east, north]].
// Uses the same unwrapped longitudes as the lines, so a Pacific crossing is
// framed across the Pacific rather than across the whole world.
export function routeBounds(route, geojson = routeGeoJSON(route)) {
  const points = geojson.features.flatMap((f) => f.geometry.coordinates)
  if (points.length === 0) points.push(...route.pins.map((p) => [p.lon, p.lat]))
  if (points.length === 0) return null
  let [west, south] = points[0]
  let [east, north] = points[0]
  for (const [lon, lat] of points) {
    west = Math.min(west, lon); east = Math.max(east, lon)
    south = Math.min(south, lat); north = Math.max(north, lat)
  }
  return [[west, south], [east, north]]
}

function pinOf(route, stop) {
  return route.pins.find((p) => p.id === stop.pinId)
}
