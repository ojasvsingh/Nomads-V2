import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { verifyEmail } from '../api/auth'
import useAuthStore from '../store/authStore'
import useResendVerification, { refreshUser, resendLabel } from '../hooks/useResendVerification'
import './Auth.css'

// One request per token, even if React mounts the page twice (StrictMode)
// or the page re-renders: a used link stops working after the first call.
const attempts = new Map() // token -> promise of the result

function check(token) {
  if (!attempts.has(token)) {
    attempts.set(token, verifyEmail(token)
      // email: the confirmed address, masked (o***@gmail.com). sameAccount:
      // true / false if signed in as that account or another one, null if not signed in.
      .then((res) => ({
        state: res.data.status === 'verified' ? 'verified' : 'already',
        message: res.data.message, email: res.data.email || null, sameAccount: res.data.sameAccount ?? null
      }))
      .catch((err) => {
        const code = err.response?.data?.code
        if (code === 'TOKEN_EXPIRED') return { state: 'expired', message: err.response.data.error }
        if (code === 'TOKEN_INVALID') return { state: 'invalid', message: err.response.data.error }
        attempts.delete(token) // a network or server error can be retried
        return { state: 'error', message: err.response?.data?.error || "Couldn't reach Nomads. Check your connection and try again." }
      }))
  }
  return attempts.get(token)
}

const NO_TOKEN = { state: 'invalid', message: 'This page needs the link from your confirmation email.' }

export default function VerifyEmail() {
  const [params] = useSearchParams()
  const token = params.get('token') || ''
  const navigate = useNavigate()
  const loggedIn = Boolean(useAuthStore((s) => s.token))
  const me = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  const [result, setResult] = useState(token ? null : NO_TOKEN)
  const [retry, setRetry] = useState(0)
  const resendState = useResendVerification()

  useEffect(() => {
    if (!token) { setResult(NO_TOKEN); return }
    let live = true
    setResult(null)
    check(token).then(async (r) => {
      if (!live) return
      setResult(r)
      // Signed in as the account just confirmed: refresh it so the banner goes.
      // Signed in as someone else: leave that user alone.
      if ((r.state === 'verified' || r.state === 'already') && r.sameAccount === true && useAuthStore.getState().token) await refreshUser().catch(() => {})
    })
    return () => { live = false }
  }, [token, retry])

  const continueButton = loggedIn
    ? <Link to="/dashboard" className="btn btn-primary auth-submit">Go to your dashboard</Link>
    : <Link to="/login" className="btn btn-primary auth-submit">Sign in</Link>

  const resendBlock = (
    <>
      <button type="button" className="btn btn-primary auth-submit" onClick={resendState.resend} disabled={resendState.sending || resendState.cooldown > 0}>
        {resendState.cooldown > 0 || resendState.sending ? resendLabel(resendState) : 'Send me a new link'}
      </button>
      {resendState.notice && (
        <p className={resendState.notice.kind === 'error' ? 'error-text' : 'auth-notice'} role="status">{resendState.notice.text}</p>
      )}
    </>
  )

  let icon = '✉️', title = 'Confirming your email…', body = null, actions = null
  if (result?.state === 'verified' || result?.state === 'already') {
    const fresh = result.state === 'verified'
    const email = result.email ? <strong className="auth-email">{result.email}</strong> : 'your email'
    icon = fresh ? '🎉' : '✅'
    title = fresh ? 'Email confirmed' : 'Already confirmed'
    if (loggedIn && result.sameAccount === false) {
      // Confirmed someone else's account: say so, and keep this user signed in.
      body = (
        <p className="auth-subtitle">
          This confirmed {email}. You're signed in as <strong>{me?.username || 'another account'}</strong>.
        </p>
      )
      actions = (
        <div className="auth-actions">
          <button type="button" className="btn btn-primary" onClick={() => { logout(); navigate('/login') }}>
            Log out and sign in as that account
          </button>
          <Link to="/dashboard" className="btn btn-secondary">Continue as {me?.username || 'yourself'}</Link>
        </div>
      )
    } else if (loggedIn && result.sameAccount === true) {
      body = (
        <p className="auth-subtitle">
          {fresh ? <>Thanks! {email} is confirmed, and Explore and sharing are unlocked. We've sent you a short welcome email too.</>
            : <>{email} is already confirmed. You're all set.</>}
        </p>
      )
      actions = <Link to="/dashboard" className="btn btn-primary auth-submit">Go to your dashboard</Link>
    } else {
      body = (
        <p className="auth-subtitle">
          {fresh ? <>Thanks! {email} is confirmed. Log in to start using Explore and sharing.</>
            : <>{email} is already confirmed. Log in to carry on.</>}
        </p>
      )
      actions = <Link to="/login" className="btn btn-primary auth-submit">Log in</Link>
    }
  } else if (result?.state === 'expired') {
    icon = '⌛'; title = 'This link has expired'
    body = <p className="auth-subtitle">Confirmation links last 24 hours. {loggedIn ? "We'll send you a fresh one." : 'Sign in and we can send you a fresh one.'}</p>
    actions = loggedIn ? resendBlock : continueButton
  } else if (result?.state === 'invalid') {
    icon = '🔗'; title = "This link isn't valid"
    body = <p className="auth-subtitle">{result.message} If you asked for a new link, use the newest email.</p>
    actions = loggedIn ? <>{resendBlock}<p className="auth-switch"><Link to="/dashboard">Go to your dashboard</Link></p></> : continueButton
  } else if (result?.state === 'error') {
    icon = '⚠️'; title = "Couldn't confirm your email"
    body = <p className="auth-subtitle">{result.message}</p>
    actions = <button type="button" className="btn btn-primary auth-submit" onClick={() => setRetry((n) => n + 1)}>Try again</button>
  }

  return (
    <div className="page auth-page">
      <div className="card auth-card verify-card" aria-live="polite">
        <div className="auth-logo" aria-hidden="true">{icon}</div>
        <h1>{title}</h1>
        {!result && <p className="auth-subtitle">Just a moment.</p>}
        {body}
        {actions}
      </div>
    </div>
  )
}
