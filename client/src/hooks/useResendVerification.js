import { useEffect, useState } from 'react'
import { resendVerification, getMe } from '../api/auth'
import useAuthStore from '../store/authStore'

const COOLDOWN_S = 60

// Shared by every Resend button, so the banner and the "Check your email"
// screen keep one cooldown between them.
let cooldownUntil = 0
const secondsLeft = () => Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000))
export const startResendCooldown = (seconds = COOLDOWN_S) => { cooldownUntil = Date.now() + seconds * 1000 }

// Re-reads the logged-in user, e.g. after their email was confirmed.
export async function refreshUser() {
  const { token, setUser } = useAuthStore.getState()
  if (!token) return null
  const res = await getMe()
  setUser(res.data)
  return res.data
}

// { resend, sending, cooldown (seconds left), notice: { kind: 'ok' | 'error', text } | null }
export default function useResendVerification() {
  const [sending, setSending] = useState(false)
  const [cooldown, setCooldown] = useState(secondsLeft())
  const [notice, setNotice] = useState(null)

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = setInterval(() => setCooldown(secondsLeft()), 1000)
    return () => clearInterval(timer)
  }, [cooldown > 0]) // eslint-disable-line react-hooks/exhaustive-deps

  const resend = async () => {
    if (sending || secondsLeft() > 0) return
    setSending(true)
    setNotice(null)
    try {
      const res = await resendVerification()
      if (res.data.status === 'already_verified') {
        setNotice({ kind: 'ok', text: 'Your email is already confirmed.' })
        await refreshUser().catch(() => {})
      } else {
        setNotice({ kind: 'ok', text: res.data.message || 'Sent! Check your inbox.' })
        startResendCooldown()
      }
    } catch (err) {
      const retry = Number(err.response?.headers?.['retry-after'])
      if (err.response?.status === 429 && retry > 0) startResendCooldown(Math.min(retry, 3600))
      setNotice({ kind: 'error', text: err.response?.data?.error || "Couldn't send the email. Please try again." })
    } finally {
      setSending(false)
      setCooldown(secondsLeft())
    }
  }

  return { resend, sending, cooldown, notice }
}

// "Resend", "Sending…", "Resend in 42s" or "Resend in 12 min".
export function resendLabel({ sending, cooldown }) {
  if (sending) return 'Sending…'
  if (cooldown > 120) return `Resend in ${Math.ceil(cooldown / 60)} min`
  if (cooldown > 0) return `Resend in ${cooldown}s`
  return 'Resend'
}
