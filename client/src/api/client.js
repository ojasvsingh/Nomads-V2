import axios from 'axios'
import useAuthStore from '../store/authStore'

// Single axios instance shared by every API module.
const API = axios.create({
  baseURL: import.meta.env.VITE_API_URL || 'http://localhost:5001/api'
})

// Attach the JWT from localStorage to every request.
API.interceptors.request.use((config) => {
  const token = localStorage.getItem('token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

// A 401 means the token is missing, expired or invalid: log out so
// ProtectedRoute redirects to /login. Login and register are skipped so a
// wrong password still surfaces its normal error to the form.
const AUTH_ENDPOINTS = ['/auth/login', '/auth/register']

export const EMAIL_NOT_VERIFIED = 'EMAIL_NOT_VERIFIED'
export const EMAIL_NOT_VERIFIED_EVENT = 'nomads:email-not-verified'

API.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && !AUTH_ENDPOINTS.includes(error.config?.url)) {
      useAuthStore.getState().logout()
    }
    // A feature that needs a confirmed email: make sure the banner is showing
    // (and draw attention to it). The page shows the server's message.
    if (error.response?.status === 403 && error.response.data?.code === EMAIL_NOT_VERIFIED) {
      const { user, setUser } = useAuthStore.getState()
      if (user && user.emailVerified !== false) setUser({ ...user, emailVerified: false })
      window.dispatchEvent(new Event(EMAIL_NOT_VERIFIED_EVENT))
    }
    return Promise.reject(error)
  }
)

export default API
