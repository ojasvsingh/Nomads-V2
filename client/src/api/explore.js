import API from './client'

export const listConversations = () => API.get('/explore/conversations')
export const getConversation = (id) => API.get(`/explore/conversations/${id}`)
export const deleteConversation = (id) => API.delete(`/explore/conversations/${id}`)
// Without a conversationId, the server starts a new chat.
export const sendExploreMessage = (message, conversationId) =>
  API.post('/explore/messages', conversationId ? { conversationId, message } : { message })
// Saves the trip plan stored with a reply (or updates the trip this chat's
// plans were saved as). overrides: { name, countryCodes, startDate, endDate,
// planNotes } from the "Edit details first" form.
export const savePlan = (conversationId, messageId, overrides) =>
  API.post('/explore/plans/save', { conversationId, messageId, ...(overrides && { overrides }) })
