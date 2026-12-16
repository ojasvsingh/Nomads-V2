import API from './client'

export const askExplore = (message) => API.post('/explore', { message })
export const getExploreHistory = () => API.get('/explore')
