import API from './client'

export const getVisitedCountries = () => API.get('/map')
export const toggleCountry = (data) => API.post('/map/toggle', data)