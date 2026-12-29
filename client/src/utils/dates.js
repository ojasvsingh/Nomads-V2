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

// A trip is upcoming until its start date: it starts after today.
export function isUpcoming(trip, now = new Date()) {
  return Boolean(trip?.startDate) && String(trip.startDate).slice(0, 10) > localToday(now)
}
