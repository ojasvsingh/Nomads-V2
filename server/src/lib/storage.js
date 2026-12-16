// The only module that knows where photos live.
//
// The database stores bare filenames (e.g. "1782017601119-744420621.jpg").
// Everything that leaves the API is a full URL. Moving to S3 later means
// changing saveFile() and toUrl() here; nothing else should need to know.

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

// Local disk backend.
const LOCAL_DIR = path.join(__dirname, '../../public/uploads')
const PUBLIC_PATH = '/uploads'
const BASE_URL = (
  process.env.UPLOADS_BASE_URL || `http://localhost:${process.env.PORT || 5000}${PUBLIC_PATH}`
).replace(/\/+$/, '')

if (!fs.existsSync(LOCAL_DIR)) fs.mkdirSync(LOCAL_DIR, { recursive: true })

// Saves an uploaded file ({ buffer, originalname }, as multer's memoryStorage
// gives it) and returns its stored filename.
async function saveFile({ buffer, originalname }) {
  const unique = `${Date.now()}-${crypto.randomInt(1e9)}`
  const filename = unique + path.extname(originalname || '').toLowerCase()
  await fs.promises.writeFile(path.join(LOCAL_DIR, filename), buffer)
  return filename
}

// filename -> full URL. Values that are already full URLs (rows not yet
// migrated, or photos hosted elsewhere) are returned unchanged.
function toUrl(filename) {
  if (!filename || isFullUrl(filename)) return filename
  return `${BASE_URL}/${encodeURIComponent(filename)}`
}

// Full URL (with or without a query string) -> filename. Only URLs that point
// at our uploads path are converted; anything else, including empty values and
// URLs on other sites, is returned unchanged so no data is lost.
function toFilename(value) {
  if (!value || typeof value !== 'string') return value
  if (!isFullUrl(value)) return path.basename(value)

  let url
  try {
    url = new URL(value)
  } catch {
    return value
  }
  const prefix = `${PUBLIC_PATH}/`
  if (!url.pathname.startsWith(prefix)) return value
  const name = decodeURIComponent(url.pathname.slice(prefix.length))
  if (!name || name.includes('/')) return value
  return name
}

function isFullUrl(value) {
  return /^https?:\/\//i.test(value)
}

module.exports = {
  saveFile,
  toUrl,
  toFilename,
  // Only for serving local files with express.static; goes away with S3.
  LOCAL_DIR,
  PUBLIC_PATH
}
