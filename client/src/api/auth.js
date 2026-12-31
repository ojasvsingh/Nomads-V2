import API from './client'

//request functions to register login and getMe information. Sends the 
export const register = (data) => API.post('/auth/register', data)
export const login = (data) => API.post('/auth/login', data)
export const getMe = () => API.get('/auth/me')
// Email confirmation. verifyEmail works logged in or out (the link may be
// opened anywhere); resendVerification needs a login.
export const verifyEmail = (token) => API.post('/auth/verify-email', { token })
export const resendVerification = () => API.post('/auth/resend-verification')
