// Usage limits, counted in Postgres (the UsageCounter table) so they hold
// across every server instance (AWS Lambda keeps no shared memory).
//
// Each limit counts in fixed windows (e.g. a UTC day, or 15-minute blocks).
// A count is one atomic INSERT ... ON CONFLICT DO UPDATE ... RETURNING, so
// requests arriving at the same moment each get their own number and can't
// slip past the limit together.
//
// Every limit can be changed with an environment variable (see LIMITS).
// IPs and emails are never stored: keys hold a keyed hash (HMAC-SHA256).

const crypto = require('crypto')
const prisma = require('./prisma')

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// name: { env, default limit, window, message for the person who hit it }
const DEFINITIONS = {
  exploreUser: {
    env: 'LIMIT_EXPLORE_PER_USER_PER_DAY', limit: 30, windowMs: DAY,
    message: (l) => `You've sent all ${l} Explore messages for today. You can chat again tomorrow.`
  },
  exploreGlobal: {
    env: 'LIMIT_EXPLORE_TOTAL_PER_DAY', limit: 150, windowMs: DAY,
    message: () => 'Explore is very popular today and has reached its daily limit. Please try again tomorrow.'
  },
  loginEmailIp: {
    env: 'LIMIT_FAILED_LOGINS_PER_EMAIL_IP_PER_15_MIN', limit: 10, windowMs: 15 * MINUTE,
    message: () => 'Too many failed sign-in attempts. Please wait a few minutes and try again.'
  },
  loginIp: {
    env: 'LIMIT_FAILED_LOGINS_PER_IP_PER_15_MIN', limit: 50, windowMs: 15 * MINUTE,
    message: () => 'Too many failed sign-in attempts from your network. Please wait a few minutes and try again.'
  },
  signupIp: {
    env: 'LIMIT_SIGNUPS_PER_IP_PER_HOUR', limit: 5, windowMs: HOUR,
    message: () => 'Too many accounts have been created from your network. Please try again later.'
  },
  signupGlobal: {
    env: 'LIMIT_SIGNUPS_TOTAL_PER_DAY', limit: 50, windowMs: DAY,
    message: () => "We've reached today's limit for new accounts. Please try again tomorrow."
  },
  uploadUser: {
    env: 'LIMIT_PHOTO_UPLOADS_PER_USER_PER_DAY', limit: 200, windowMs: DAY,
    message: (l) => `You've reached today's limit of ${l} photo uploads. You can upload more tomorrow.`
  },
  shareViewIp: {
    env: 'LIMIT_SHARED_TRIP_VIEWS_PER_IP_PER_HOUR', limit: 300, windowMs: HOUR,
    message: () => 'Too many shared trips have been opened from your network. Please try again in a little while.'
  },
  verifyEmailUser: {
    env: 'LIMIT_VERIFY_EMAILS_PER_USER_PER_HOUR', limit: 3, windowMs: HOUR,
    message: () => "We've sent you a few confirmation emails already. Please check your inbox (and spam folder), or try again in an hour."
  },
  verifyEmailGlobal: {
    env: 'LIMIT_VERIFY_EMAILS_TOTAL_PER_DAY', limit: 80, windowMs: DAY,
    message: () => "We can't send more confirmation emails today. Please try again tomorrow."
  },
  placesUser: {
    env: 'LIMIT_PLACE_LOOKUPS_PER_USER_PER_DAY', limit: 300, windowMs: DAY,
    message: (l) => `You've reached today's limit of ${l} place lookups. You can look up more places tomorrow.`
  }
}

// The limits in force: defaults, overridden by environment variables.
// A value that isn't a whole number of at least 1 stops the server at startup.
const LIMITS = Object.fromEntries(Object.entries(DEFINITIONS).map(([name, d]) => {
  const raw = process.env[d.env]
  let limit = d.limit
  if (raw !== undefined && raw !== '') {
    limit = Number(raw)
    if (!Number.isInteger(limit) || limit < 1)
      throw new Error(`${d.env} must be a whole number of at least 1 (got "${raw}").`)
  }
  return [name, { ...d, name, limit }]
}))

// ---- keys ----

// Keyed hash, so a leaked database doesn't reveal IPs or emails.
// LIMITS_HASH_SECRET can be set separately; otherwise JWT_SECRET is used.
const hashSecret = () => process.env.LIMITS_HASH_SECRET || process.env.JWT_SECRET
const hashed = (value) =>
  crypto.createHmac('sha256', `usage-limits:${hashSecret()}`).update(String(value)).digest('base64url').slice(0, 32)

const ipKey = (req) => `ip:${hashed(req.ip || req.socket?.remoteAddress || 'unknown')}`
const emailKey = (email) => `email:${hashed(String(email).trim().toLowerCase())}`
const userKey = (userId) => `user:${userId}`
const ALL = 'all'

// ---- counting ----

const CLEANUP_CHANCE = 0.02 // about 1 in 50 counts also removes expired rows

// Adds `amount` to a counter and returns the result. Over the limit means
// ok: false; the caller should refuse (and may refund()).
async function consume(name, subject, amount = 1) {
  const def = LIMITS[name]
  if (!def) throw new Error(`Unknown usage limit: ${name}`)
  const now = Date.now()
  const windowStart = new Date(Math.floor(now / def.windowMs) * def.windowMs)
  const windowEnd = new Date(windowStart.getTime() + def.windowMs)
  const key = `${name}:${subject}`

  const rows = await prisma.$queryRaw`
    INSERT INTO "UsageCounter" ("key", "windowStart", "count", "expiresAt")
    VALUES (${key}, ${windowStart}, ${amount}, ${windowEnd})
    ON CONFLICT ("key", "windowStart")
    DO UPDATE SET "count" = "UsageCounter"."count" + EXCLUDED."count"
    RETURNING "count"`
  const count = Number(rows[0].count)

  if (Math.random() < CLEANUP_CHANCE) cleanup().catch((err) => console.warn('Usage counter cleanup failed:', err.message))

  return {
    ok: count <= def.limit,
    name, key, windowStart, amount, count,
    limit: def.limit,
    retryAfter: Math.max(1, Math.ceil((windowEnd.getTime() - now) / 1000)),
    message: def.message(def.limit)
  }
}

// Gives back what consume() took (e.g. when the work then failed, or a login
// succeeded). Never goes below zero.
async function refund(result) {
  if (!result) return
  await prisma.$executeRaw`
    UPDATE "UsageCounter" SET "count" = GREATEST("count" - ${result.amount}, 0)
    WHERE "key" = ${result.key} AND "windowStart" = ${result.windowStart}`
}

// Checks several limits in order. Stops at the first one that's over,
// refunding the ones already counted, so a refused request uses up nothing.
// checks: [[name, subject, amount?], ...]
// Returns { ok: true, results } or { ok: false, blocked, results }.
async function consumeAll(checks) {
  const results = []
  for (const [name, subject, amount] of checks) {
    const r = await consume(name, subject, amount ?? 1)
    if (!r.ok) {
      await Promise.all([...results, r].map(refund))
      return { ok: false, blocked: r, results: [] }
    }
    results.push(r)
  }
  return { ok: true, results }
}

const refundAll = (results) => Promise.all((results || []).map(refund))

// 429 with a friendly message and Retry-After (seconds).
function sendTooMany(res, blocked) {
  res.set('Retry-After', String(blocked.retryAfter))
  return res.status(429).json({ error: blocked.message, retryAfter: blocked.retryAfter })
}

// Removes rows whose window has ended. The time is passed in the same way
// as when rows are written, so the comparison is consistent whatever the
// database's time zone setting.
async function cleanup() {
  await prisma.$executeRaw`DELETE FROM "UsageCounter" WHERE "expiresAt" < ${new Date()}`
}

module.exports = { LIMITS, consume, consumeAll, refund, refundAll, sendTooMany, cleanup, ipKey, emailKey, userKey, ALL, hashed }
