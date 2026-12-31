// Sorting trips into happening now / upcoming / past, shared by My Trips and
// the dashboard so both always agree. The phase itself comes from tripPhase.
import { tripPhase } from './dates'

const day = (value) => String(value || '').slice(0, 10)
const byStart = (a, b) => day(a.startDate).localeCompare(day(b.startDate)) || a.id - b.id
// Most recently ended first; then the later start, then the newer trip.
const byNewest = (a, b) =>
  day(b.endDate).localeCompare(day(a.endDate)) || day(b.startDate).localeCompare(day(a.startDate)) || b.id - a.id

// { current: happening now (earliest start first), upcoming (soonest first), past (newest first) }
export function groupTrips(trips, now = new Date()) {
  const groups = { current: [], upcoming: [], past: [] }
  for (const trip of trips) groups[tripPhase(trip, now)].push(trip)
  groups.current.sort(byStart)
  groups.upcoming.sort(byStart)
  groups.past.sort(byNewest)
  return groups
}
