const router = require('express').Router()
const multer = require('multer')
const path = require('path')
const fs = require('fs')
const authMiddleware = require('../middleware/auth')

const uploadsDir = path.join(__dirname, '../../public/uploads')
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true })

const storage = multer.diskStorage({
  destination: uploadsDir,
  filename: (req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`
    cb(null, unique + path.extname(file.originalname).toLowerCase())
  }
})

const MAX_FILE_MB = 10
const MAX_FILES = 10

const upload = multer({
  storage,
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
// Multer removes any files it already wrote to disk when it errors.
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

router.post('/', authMiddleware, uploadPhotos, (req, res) => {
  const baseUrl = `${req.protocol}://${req.get('host')}`
  const urls = req.files.map(f => `${baseUrl}/uploads/${f.filename}`)
  res.json({ urls })
})

module.exports = router
