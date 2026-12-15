// Trip and memory dates are calendar dates stored as UTC midnight
// (e.g. "2025-03-14T00:00:00.000Z"). Formatting them in the viewer's local
// time zone shifts them back a day anywhere west of UTC, so always format
// them in UTC. Don't use this for real timestamps like createdAt.
export function formatDate(value, options = {}) {
  if (!value) return ''
  return new Date(value).toLocaleDateString(undefined, { ...options, timeZone: 'UTC' })
}
