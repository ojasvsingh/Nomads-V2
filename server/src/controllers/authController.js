const bcrypt = require('bcryptjs') //hashes passwords
const jwt = require('jsonwebtoken') //token
const prisma = require('../lib/prisma') //connects to db
const { consumeAll, refundAll, sendTooMany, ipKey, emailKey, userKey, ALL } = require('../lib/limits')
const { hashToken, newVerificationLink } = require('../lib/emailVerification')
const { sendVerificationEmail, sendWelcomeEmail } = require('../lib/email')

// New passwords: 8 to 72 characters. bcrypt only uses the first 72 bytes, so
// longer ones (or ones whose accented letters/emoji push past 72 bytes) are
// refused rather than silently cut short. Existing accounts are unaffected:
// sign-in only checks the password against the stored hash.
const PASSWORD_MIN = 8
const PASSWORD_MAX = 72
const EMAIL_MAX = 254
const USERNAME_MAX = 50
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const isText = (v) => typeof v === 'string'

// The user as the website sees it.
const userJson = (user) => ({
  id: user.id, username: user.username, email: user.email, emailVerified: Boolean(user.emailVerifiedAt)
})

// Counts one confirmation email against the limits. Returns the limit result.
const countVerifyEmail = (userId) =>
  consumeAll([['verifyEmailUser', userKey(userId)], ['verifyEmailGlobal', ALL]])

//creates token with username and password
const generateToken = (user) =>
  jwt.sign({ id: user.id, username: user.username }, process.env.JWT_SECRET, { expiresIn: '7d' })

function registerError({ email, username, password }) {
  if (!isText(email) || !isText(username) || !isText(password) || !email || !username.trim() || !password)
    return 'Email, username and password are required'
  if (email.length > EMAIL_MAX || !EMAIL_RE.test(email)) return 'Please enter a valid email address'
  if (username.length > USERNAME_MAX) return `Usernames can be at most ${USERNAME_MAX} characters`
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX)
    return `Passwords must be ${PASSWORD_MIN} to ${PASSWORD_MAX} characters`
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX)
    return 'That password is too long once accented letters or emoji are counted. Please use a shorter one'
  return null
}

//register function
exports.register = async (req, res) => {
  const body = req.body || {}
  const invalid = registerError(body)
  if (invalid) return res.status(400).json({ error: invalid })
  const { email, username, password } = body

  // Counts account creations per network and for the whole app. Refunded
  // below when no account is created.
  const limit = await consumeAll([['signupIp', ipKey(req)], ['signupGlobal', ALL]])
  if (!limit.ok) return sendTooMany(res, limit.blocked)

  //if someone has that user or email reject the register
  try {
    const exists = await prisma.user.findFirst({
      where: { OR: [{ email }, { username }] }
    })
    if (exists) {
      await refundAll(limit.results)
      return res.status(409).json({ error: 'Email or username already taken' })
    }

    //hash the password and put it in the db (unverified, with a 24-hour confirmation link)
    const passwordHash = await bcrypt.hash(password, 10)
    const { user, link } = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({ data: { email, username, passwordHash } })
      return { user: created, link: await newVerificationLink(tx, created.id) }
    })

    // Sent before responding (Lambda pauses afterwards). Email problems never
    // stop the signup: the user can resend from the banner.
    let emailSent = false
    const emailLimit = await countVerifyEmail(user.id).catch(() => ({ ok: false }))
    if (emailLimit.ok) {
      const result = await sendVerificationEmail(user, link)
      emailSent = result.sent || Boolean(result.logged)
      if (!emailSent) await refundAll(emailLimit.results).catch(() => {})
    } else {
      console.warn(JSON.stringify({ event: 'email_skipped', kind: 'verification', reason: 'daily limit' }))
    }

    //return token and user info for login
    res.status(201).json({ token: generateToken(user), user: userJson(user), verificationEmailSent: emailSent })
  } catch (err) {
    console.error('REGISTER ERROR:', err)
    await refundAll(limit.results).catch(() => {})
    res.status(500).json({ error: 'Server error' })
  }
}

//login function => looks up user by email and compares the password against stored hash, if valid return token and user info
exports.login = async (req, res) => {
  const { email, password } = req.body || {}
  if (!isText(email) || !isText(password) || !email || !password)
    return res.status(400).json({ error: 'Email and password are required' })

  // Every attempt is counted up front (so simultaneous attempts can't slip
  // past), then given back if it succeeds: only failed sign-ins add up.
  const ip = ipKey(req)
  const limit = await consumeAll([['loginEmailIp', `${emailKey(email)}|${ip}`], ['loginIp', ip]])
  if (!limit.ok) return sendTooMany(res, limit.blocked)

  try {
    const user = await prisma.user.findUnique({ where: { email } })
    if (!user) return res.status(401).json({ error: 'Invalid credentials' })

    const valid = await bcrypt.compare(password, user.passwordHash)
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' })

    await refundAll(limit.results)
    res.json({ token: generateToken(user), user: userJson(user) })
  } catch (err) {
    console.error('LOGIN ERROR:', err)
    await refundAll(limit.results).catch(() => {}) // our fault, not a failed sign-in
    res.status(500).json({ error: 'Server error' })
  }
}

//function to fetch the currenclty logged in user's profile. Protected by auth middleware so req.user already has their id from the token
exports.me = async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { id: true, email: true, username: true, displayName: true, bio: true, avatarUrl: true, isPrivate: true, emailVerifiedAt: true }
    })
    if (!user) return res.status(401).json({ error: 'Invalid token' })
    const { emailVerifiedAt, ...rest } = user
    res.json({ ...rest, emailVerified: Boolean(emailVerifiedAt) })
  } catch {
    res.status(500).json({ error: 'Server error' })
  }
}


// The logged-in user's id from an Authorization header, if there is a valid
// one; null otherwise. For endpoints that work logged in or out.
function optionalUserId(req) {
  const token = req.headers.authorization?.split(' ')[1]
  if (!token) return null
  try {
    return jwt.verify(token, process.env.JWT_SECRET).id ?? null
  } catch {
    return null
  }
}

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/ // 32 random bytes, base64url
const INVALID_LINK = {
  code: 'TOKEN_INVALID',
  error: "This confirmation link isn't valid. It may have been replaced by a newer one, or already used."
}
const EXPIRED_LINK = {
  code: 'TOKEN_EXPIRED',
  error: 'This confirmation link has expired. Links last 24 hours: sign in and resend it to get a new one.'
}
const ALREADY = { status: 'already_verified', message: 'Your email is already confirmed.' }

// "o***@gmail.com": enough to recognise the address, not to read it.
function maskEmail(email) {
  const at = String(email).lastIndexOf('@')
  if (at < 1) return '***'
  return `${Array.from(email.slice(0, at))[0]}***${email.slice(at)}`
}

// What the verify page shows: the confirmed address (masked) and whether
// the caller is signed in as that account (true/false), or not signed in (null).
const verifiedFor = (req, user) => {
  const callerId = optionalUserId(req)
  return { email: maskEmail(user.email), sameAccount: callerId ? callerId === user.id : null }
}

// Sends the welcome email the first time only: welcomeSentAt is claimed
// atomically before sending, so two requests can't both send it. If the
// send fails the claim is released (it wasn't sent).
async function welcomeOnce(user) {
  const claim = await prisma.user.updateMany({ where: { id: user.id, welcomeSentAt: null }, data: { welcomeSentAt: new Date() } })
  if (!claim.count) return
  const result = await sendWelcomeEmail(user)
  if (!result.sent && !result.logged) {
    await prisma.user.update({ where: { id: user.id }, data: { welcomeSentAt: null } }).catch(() => {})
  }
}

// POST /api/auth/verify-email { token }  (public: the link may be opened logged out)
exports.verifyEmail = async (req, res) => {
  const token = req.body?.token
  try {
    const record = typeof token === 'string' && TOKEN_RE.test(token)
      ? await prisma.emailVerificationToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } })
      : null

    if (!record) {
      // A used link has no token left. If it's an already-verified user
      // opening it again while logged in, say so rather than "invalid".
      const callerId = optionalUserId(req)
      if (callerId) {
        const caller = await prisma.user.findUnique({ where: { id: callerId }, select: { id: true, email: true, emailVerifiedAt: true } })
        if (caller?.emailVerifiedAt) return res.json({ ...ALREADY, ...verifiedFor(req, caller) })
      }
      return res.status(400).json(INVALID_LINK)
    }

    if (record.user.emailVerifiedAt) {
      await prisma.emailVerificationToken.deleteMany({ where: { userId: record.userId } })
      return res.json({ ...ALREADY, ...verifiedFor(req, record.user) })
    }
    if (record.expiresAt < new Date()) return res.status(400).json(EXPIRED_LINK)

    const user = await prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: new Date() } })
      await tx.emailVerificationToken.deleteMany({ where: { userId: record.userId } })
      return updated
    })

    // Awaited before responding; never fails the verification.
    await welcomeOnce(user).catch((err) => console.error('Welcome email error:', err.message))

    res.json({ status: 'verified', message: 'Thanks! Your email is confirmed.', ...verifiedFor(req, user) })
  } catch (err) {
    console.error('VERIFY EMAIL ERROR:', err)
    res.status(500).json({ error: 'Server error' })
  }
}

// POST /api/auth/resend-verification  (logged in)
exports._internals = { maskEmail }

exports.resendVerification = async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } })
    if (!user) return res.status(401).json({ error: 'Invalid token' })
    if (user.emailVerifiedAt) return res.json(ALREADY)

    const limit = await countVerifyEmail(user.id)
    if (!limit.ok) return sendTooMany(res, limit.blocked)

    const link = await newVerificationLink(prisma, user.id) // older links stop working
    const result = await sendVerificationEmail(user, link)
    if (!result.sent && !result.logged) {
      await refundAll(limit.results).catch(() => {})
      return res.status(502).json({ error: "We couldn't send the email right now. Please try again in a few minutes." })
    }
    res.json({ status: 'sent', message: `We've sent a new link to ${user.email}.`, email: user.email })
  } catch (err) {
    console.error('RESEND VERIFICATION ERROR:', err)
    res.status(500).json({ error: 'Server error' })
  }
}
