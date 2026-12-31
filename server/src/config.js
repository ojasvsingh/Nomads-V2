// Server settings from the environment, checked once at startup.
require('dotenv').config({ quiet: true })

// Without these the server can't work at all, so stop straight away with a
// clear message instead of failing on the first request.
const REQUIRED = ['DATABASE_URL', 'JWT_SECRET', 'ANTHROPIC_API_KEY']
const missing = REQUIRED.filter((name) => !process.env[name] || !process.env[name].trim())
if (missing.length) {
  throw new Error(
    `Missing required environment variable(s): ${missing.join(', ')}. ` +
    'Set them in server/.env (see server/.env.example) or in your hosting settings.'
  )
}

// Website addresses allowed to call the API, comma separated.
const CLIENT_ORIGINS = (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean)

// Proxy headers (X-Forwarded-For) decide the client's IP only when
// TRUST_PROXY is set: "true", a number of proxy hops (e.g. "1"), or a list
// of trusted addresses/subnets in Express's format. Unset means the direct
// connection's address is used and forwarded headers are ignored.
function parseTrustProxy(raw) {
  if (raw === undefined || raw.trim() === '' || raw.trim().toLowerCase() === 'false') return null
  const v = raw.trim()
  if (v.toLowerCase() === 'true') return true
  if (/^\d+$/.test(v)) return Number(v)
  return v
}
const TRUST_PROXY = parseTrustProxy(process.env.TRUST_PROXY)

// The website's address, used for links and the logo in emails. Defaults to
// the first CLIENT_ORIGIN.
const APP_URL = (process.env.APP_URL || CLIENT_ORIGINS[0] || 'http://localhost:5173').trim().replace(/\/+$/, '')

module.exports = { CLIENT_ORIGINS, TRUST_PROXY, APP_URL, PORT: process.env.PORT || 5001 }
