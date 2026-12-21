import API from './client'

export const createTrip = (data) => API.post('/trips', data)
export const getTrips = () => API.get('/trips')
export const getTrip = (id) => API.get(`/trips/${id}`)
export const updateTrip = (id, data) => API.put(`/trips/${id}`, data)
export const deleteTrip = (id) => API.delete(`/trips/${id}`)

// Creates a trip and all its memories at once. Photos are upload filenames.
export const importTrip = (data) => API.post('/trips/import', data)

// Share links (owner only). Each resolves to
// { shareToken, sharedAt, isPublic, publicMemories, totalMemories }.
export const createShareLink = (id) => API.post(`/trips/${id}/share`)
export const regenerateShareLink = (id) => API.post(`/trips/${id}/share/regenerate`)
export const stopSharing = (id) => API.delete(`/trips/${id}/share`)
