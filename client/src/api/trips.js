import API from './client'

export const createTrip = (data) => API.post('/trips', data)
export const getTrips = () => API.get('/trips')
export const getTrip = (id) => API.get(`/trips/${id}`)
export const updateTrip = (id, data) => API.put(`/trips/${id}`, data)
export const deleteTrip = (id) => API.delete(`/trips/${id}`)

// Creates a trip and all its memories at once. Photos are upload filenames.
export const importTrip = (data) => API.post('/trips/import', data)
