import API from './client'

export const listConversations = () => API.get('/explore/conversations')
export const getConversation = (id) => API.get(`/explore/conversations/${id}`)
export const deleteConversation = (id) => API.delete(`/explore/conversations/${id}`)
// Without a conversationId, the server starts a new chat.
export const sendExploreMessage = (message, conversationId) =>
  API.post('/explore/messages', conversationId ? { conversationId, message } : { message })
