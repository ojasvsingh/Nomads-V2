import API from './client'

// coordinates: [{ lat, lon }] (up to 50). Resolves to
// { results: [{ lat, lon, city, country, countryCode } | null] } in input order.
export const reversePlaces = (coordinates) => API.post('/places/reverse', { coordinates })

// Place search by name (up to 5 results). Call only when the user asks
// (Search button or Enter): Nominatim doesn't allow search-as-you-type.
// Resolves to { results: [{ name, city, country, countryCode, lat, lon }] }.
export const searchPlaces = (query) => API.post('/places/search', { query })
