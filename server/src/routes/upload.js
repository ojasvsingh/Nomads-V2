const router = require('express').Router()
const authMiddleware = require('../middleware/auth')
const storage = require('../lib/storage')
const { consumeAll, refundAll, sendTooMany, userKey } = require('../lib/limits')

const MAX_PER_REQUEST = 10

// POST /api/upload   (logged in only)
// Body:     { count: 1..10 }
// Response: { uploads: [{ filename, url, fields, viewUrl }, ...] }  (count of them)
//
// Photos no longer pass through this server (AWS Lambda limits request
// size). Instead it hands out short-lived permissions, and the browser
// uploads each photo straight to S3: a multipart POST to `url` with every
// entry of `fields`, then the file as `file`. Each permission is for one new
// filename, image/jpeg only, up to 10 MB, and expires after 5 minutes.
// Save `filename` with the memory or trip; `viewUrl` is for showing it now.
router.post('/', authMiddleware, async (req, res) => {
  const count = req.body?.count
  if (!Number.isInteger(count) || count < 1 || count > MAX_PER_REQUEST)
    return res.status(400).json({ error: `count must be a whole number from 1 to ${MAX_PER_REQUEST}` })

  // Each photo counts toward the daily upload limit.
  const limit = await consumeAll([['uploadUser', userKey(req.user.id), count]])
  if (!limit.ok) return sendTooMany(res, limit.blocked)

  try {
    const uploads = await Promise.all(Array.from({ length: count }, () => storage.createUploadPermission()))
    res.json({ uploads })
  } catch (err) {
    console.error('Upload permission error:', err)
    await refundAll(limit.results).catch(() => {})
    res.status(500).json({ error: "Couldn't prepare the photo upload. Please try again." })
  }
})

module.exports = router
