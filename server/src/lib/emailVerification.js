// Email verification: tokens, and the check that holds back a few features
// (Explore, share links, making trips or memories public) until a user has
// confirmed their email.

const crypto = require('crypto')
const prisma = require('./prisma')
const { APP_URL } = require('../config')

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000

// Only the hash is stored, so a leaked database can't be used to verify anyone.
const hashToken = (token) => crypto.createHash('sha256').update(token, 'utf8').digest('hex')

// Replaces the user's links with a new one. Returns the link to email.
async function newVerificationLink(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url')
  await db.emailVerificationToken.deleteMany({ where: { userId } })
  await db.emailVerificationToken.create({
    data: { userId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + TOKEN_TTL_MS) }
  })
  return `${APP_URL}/verify-email?token=${token}`
}

const NOT_VERIFIED_CODE = 'EMAIL_NOT_VERIFIED'

// Sends 403 EMAIL_NOT_VERIFIED and returns true when the user hasn't
// confirmed their email; returns false (and sends nothing) when they have.
//   doing: what they tried, e.g. "use Explore"
async function blockUnverified(req, res, doing) {
  const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { emailVerifiedAt: true } })
  if (user?.emailVerifiedAt) return false
  res.status(403).json({
    code: NOT_VERIFIED_CODE,
    error: `Please confirm your email to ${doing}. Use the link we emailed you, or resend it from the banner at the top of the page.`
  })
  return true
}

module.exports = { hashToken, newVerificationLink, blockUnverified, NOT_VERIFIED_CODE, TOKEN_TTL_MS }
