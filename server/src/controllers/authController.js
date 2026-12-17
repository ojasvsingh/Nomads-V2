const bcrypt = require('bcryptjs') //hashes passwords
const jwt = require('jsonwebtoken') //token
const prisma = require('../lib/prisma') //connects to db
const { consumeAll, refundAll, sendTooMany, ipKey, emailKey, ALL } = require('../lib/limits')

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

    //hash the password and put it in the db
    const passwordHash = await bcrypt.hash(password, 10)
    const user = await prisma.user.create({
      data: { email, username, passwordHash }
    })

    //return token and user info for login
    res.status(201).json({ token: generateToken(user), user: { id: user.id, username: user.username, email: user.email } })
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
    res.json({ token: generateToken(user), user: { id: user.id, username: user.username, email: user.email } })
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
      select: { id: true, email: true, username: true, displayName: true, bio: true, avatarUrl: true, isPrivate: true }
    })
    res.json(user)
  } catch {
    res.status(500).json({ error: 'Server error' })
  }
}
