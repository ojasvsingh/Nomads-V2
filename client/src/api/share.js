import API from './client'

// A shared trip, for anyone with the link (no login needed). 404 when the
// link is unknown, turned off, or the trip isn't public.
export const getSharedTrip = (token) => API.get(`/share/${encodeURIComponent(token)}`)

// The full address of a trip's share link on this site.
export const shareUrl = (token) => `${window.location.origin}/share/${token}`
