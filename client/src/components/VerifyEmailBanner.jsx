import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import useAuthStore from '../store/authStore'
import useResendVerification, { refreshUser, resendLabel } from '../hooks/useResendVerification'
import { EMAIL_NOT_VERIFIED_EVENT } from '../api/client'
import './VerifyEmailBanner.css'

const REFRESH_EVERY_MS = 15_000

// A slim bar above the navbar while the user hasn't confirmed their email.
// It re-checks when the tab comes back into focus (they may have opened the
// link in another tab), and flashes when the server refuses something
// because the email isn't confirmed.
export default function VerifyEmailBanner() {
  const user = useAuthStore((s) => s.user)
  const token = useAuthStore((s) => s.token)
  const { pathname } = useLocation()
  const resendState = useResendVerification()
  const [flash, setFlash] = useState(false)
  const lastCheck = useRef(0)

  const unverified = Boolean(token && user && user.emailVerified === false)

  // The user isn't kept across reloads, only the token: load it if missing.
  useEffect(() => {
    if (token && !user) refreshUser().catch(() => {})
  }, [token, user])

  useEffect(() => {
    if (!unverified) return
    const check = () => {
      if (document.visibilityState === 'hidden' || Date.now() - lastCheck.current < REFRESH_EVERY_MS) return
      lastCheck.current = Date.now()
      refreshUser().catch(() => {})
    }
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [unverified])

  useEffect(() => {
    let timer
    const onBlocked = () => {
      setFlash(false)
      requestAnimationFrame(() => setFlash(true))
      clearTimeout(timer)
      timer = setTimeout(() => setFlash(false), 1600)
    }
    window.addEventListener(EMAIL_NOT_VERIFIED_EVENT, onBlocked)
    return () => { window.removeEventListener(EMAIL_NOT_VERIFIED_EVENT, onBlocked); clearTimeout(timer) }
  }, [])

  // The verify page shows its own result.
  if (!unverified || pathname === '/verify-email') return null

  const { resend, sending, cooldown, notice } = resendState
  return (
    <div className={`verify-banner${flash ? ' is-flashing' : ''}`} role="region" aria-label="Confirm your email">
      <p className="verify-banner-text">
        <strong>Confirm your email to unlock Explore and sharing.</strong>{' '}
        <span className="verify-banner-detail">We sent a link to {user.email}.</span>
      </p>
      <div className="verify-banner-actions">
        {notice && (
          <span className={`verify-banner-notice is-${notice.kind}`} role="status">{notice.text}</span>
        )}
        <button type="button" className="verify-banner-button" onClick={resend} disabled={sending || cooldown > 0}>
          {resendLabel({ sending, cooldown })}
        </button>
      </div>
    </div>
  )
}
