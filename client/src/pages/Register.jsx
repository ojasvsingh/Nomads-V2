import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { register } from '../api/auth'
import useAuthStore from '../store/authStore'
import useResendVerification, { resendLabel, startResendCooldown } from '../hooks/useResendVerification'
import './Auth.css'

// After signup: the confirmation email went out (or didn't); resend or carry on.
function CheckEmail({ email, sent }) {
  const navigate = useNavigate()
  const resendState = useResendVerification()
  const { resend, sending, cooldown, notice } = resendState
  return (
    <div className="page auth-page">
      <div className="card auth-card verify-card">
        <div className="auth-logo" aria-hidden="true">✉️</div>
        <h1>Check your email</h1>
        <p className="auth-subtitle">
          {sent ? "We've sent a confirmation link to" : "We couldn't send the confirmation email just now. Use Resend to try again. It goes to"}
          <br />
          <span className="auth-email">{email}</span>
          <br />
          Open it to unlock Explore and sharing. The link lasts 24 hours.
        </p>
        <div className="auth-actions">
          <button type="button" className="btn btn-primary" onClick={() => navigate('/dashboard')}>Continue to Nomads</button>
          <button type="button" className="btn btn-secondary" onClick={resend} disabled={sending || cooldown > 0}>
            {resendLabel({ sending, cooldown }) === 'Resend' ? 'Resend the email' : resendLabel({ sending, cooldown })}
          </button>
        </div>
        {notice && <p className={notice.kind === 'error' ? 'error-text' : 'auth-notice'} role="status">{notice.text}</p>}
        <p className="auth-switch">Can't find it? Check your spam folder.</p>
      </div>
    </div>
  )
}

export default function Register() {
  const [form, setForm] = useState({ email: '', username: '', password: '' })
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const [signedUp, setSignedUp] = useState(null) // { email, sent }
  const setAuth = useAuthStore((state) => state.setAuth)
  const navigate = useNavigate()

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value })
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError(null)
    setLoading(true)
    try {
      const res = await register(form)
      setAuth(res.data.user, res.data.token)
      if (res.data.user.emailVerified === false) {
        if (res.data.verificationEmailSent) startResendCooldown() // the first email just went out
        setSignedUp({ email: res.data.user.email, sent: Boolean(res.data.verificationEmailSent) })
      } else {
        navigate('/dashboard')
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Something went wrong')
    } finally {
      setLoading(false)
    }
  }

  if (signedUp) return <CheckEmail email={signedUp.email} sent={signedUp.sent} />

  return (
    <div className="page auth-page">
      <div className="card auth-card">
        <div className="auth-logo" aria-hidden="true">🧭</div>
        <h1>Join Nomads</h1>
        <p className="auth-subtitle">Create an account to start your scrapbook.</p>

        {error && <p className="error-text">{error}</p>}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              name="email"
              type="email"
              placeholder="you@example.com"
              value={form.email}
              onChange={handleChange}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="username">Username</label>
            <input
              id="username"
              name="username"
              type="text"
              placeholder="wanderlust92"
              value={form.username}
              onChange={handleChange}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              placeholder="••••••••"
              value={form.password}
              onChange={handleChange}
              minLength={8}
              maxLength={72}
              autoComplete="new-password"
              aria-describedby="password-rule"
              required
            />
            <p id="password-rule" className="auth-hint">8 to 72 characters.</p>
          </div>
          <button type="submit" className="btn btn-primary auth-submit" disabled={loading}>
            {loading ? 'Creating account…' : 'Create Account'}
          </button>
        </form>

        <p className="auth-switch">
          Already have an account? <Link to="/login">Sign in</Link>
        </p>
      </div>
    </div>
  )
}
