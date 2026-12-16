const router = require('express').Router()
const multer = require('multer')
const authMiddleware = require('../middleware/auth')
const storage = require('../lib/storage')

const MAX_FILE_MB = 10
const MAX_FILES = 10

// Files are held in memory until every check passes, then handed to
// lib/storage (S3), so a rejected upload never stores anything.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) return cb(null, true)
    const err = new Error(`"${file.originalname}" isn't an image. Only image files can be uploaded.`)
    err.code = 'NOT_AN_IMAGE'
    cb(err)
  }
})

// Run multer ourselves so its errors come back as JSON with a clear message
// instead of falling through to Express's default HTML error page.
const uploadPhotos = (req, res, next) => {
  upload.array('photos', MAX_FILES)(req, res, (err) => {
    if (!err) return next()

    if (err.code === 'NOT_AN_IMAGE') {
      return res.status(400).json({ error: err.message })
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: `Each photo must be ${MAX_FILE_MB} MB or smaller.` })
      }
      // multer reports too many files on an array field as LIMIT_UNEXPECTED_FILE
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
        return res.status(400).json({ error: `You can upload up to ${MAX_FILES} photos at a time.` })
      }
      return res.status(400).json({ error: `Photo upload failed: ${err.message}` })
    }
    console.error('Upload error:', err)
    return res.status(500).json({ error: 'Photo upload failed. Please try again.' })
  })
}

router.post('/', authMiddleware, uploadPhotos, async (req, res) => {
  try {
    const filenames = await Promise.all((req.files || []).map((f) => storage.saveFile(f)))
    // urls: presigned links for showing the photos now.
    // filenames: what to send back when saving (e.g. POST /api/trips/import).
    res.json({ urls: await Promise.all(filenames.map(storage.toUrl)), filenames })
  } catch (err) {
    console.error('Upload save error:', err)
    res.status(500).json({ error: 'Photo upload failed. Please try again.' })
  }
})

module.exports = router
