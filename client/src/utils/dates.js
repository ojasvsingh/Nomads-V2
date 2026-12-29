// Trip and memory dates are calendar dates stored as UTC midnight
// (e.g. "2025-03-14T00:00:00.000Z"). Formatting them in the viewer's local
// time zone shifts them back a day anywhere west of UTC, so always format
// them in UTC. Don't use this for real timestamps like createdAt.
export function formatDate(value, options = {}) {
  if (!value) return ''
  return new Date(value).toLocaleDateString(undefined, { ...options, timeZone: 'UTC' })
}

// Today's calendar date where the viewer is, as "YYYY-MM-DD".
export function localToday(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

// Where a trip is relative to today, using calendar dates where the viewer is:
//   'upcoming'  starts after today
//   'current'   today is between its start and end date (both included)
//   'past'      ended before today
// Trip dates are calendar dates stored as UTC midnight, so only their
// "YYYY-MM-DD" part is compared.
export function tripPhase(trip, now = new Date()) {
  const today = localToday(now)
  const start = String(trip?.startDate || '').slice(0, 10)
  const end = String(trip?.endDate || trip?.startDate || '').slice(0, 10)
  if (start > today) return 'upcoming'
  if (end >= today) return 'current'
  return 'past'
}

// A trip is upcoming until its start date: it starts after today.
export function isUpcoming(trip, now = new Date()) {
  return Boolean(trip?.startDate) && tripPhase(trip, now) === 'upcoming'
}
