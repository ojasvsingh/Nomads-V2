import API from './client'

// coordinates: [{ lat, lon }] (up to 50). Resolves to
// { results: [{ lat, lon, city, country, countryCode } | null] } in input order.
export const reversePlaces = (coordinates) => API.post('/places/reverse', { coordinates })
