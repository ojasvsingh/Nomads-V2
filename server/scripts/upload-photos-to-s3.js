// One-time copy of the photos in server/public/uploads to S3, under the same
// filenames, so filenames already in the database keep working.
//
//   node scripts/upload-photos-to-s3.js           # list what would be uploaded
//   node scripts/upload-photos-to-s3.js --apply   # upload
//
// Files already in the bucket are skipped (when the IAM user can check), so
// it is safe to run again.
// Local files are never deleted.

const fs = require('fs')
const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true })

const storage = require('../src/lib/storage')

const APPLY = process.argv.includes('--apply')
const LOCAL_DIR = path.join(__dirname, '../public/uploads')

const CONTENT_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff'
}

// true / false, or null when the bucket won't say. Without s3:ListBucket,
// S3 answers 403 instead of 404 for a missing file, so we can't tell; the
// upload is then done anyway (same name, same bytes, so it's harmless).
let warnedNoList = false
async function existsOrUnknown(name) {
  try {
    return await storage.exists(name)
  } catch (err) {
    if (err.$metadata?.httpStatusCode !== 403) throw err
    if (!warnedNoList) {
      warnedNoList = true
      console.log('  (S3 returned 403 on the existence check, which usually means the IAM user lacks s3:ListBucket.)\n')
    }
    return null
  }
}

async function main() {
  console.log(APPLY ? 'Mode: APPLY (uploading)\n' : 'Mode: dry run (nothing uploaded; pass --apply to upload)\n')

  if (!fs.existsSync(LOCAL_DIR)) {
    console.log(`No local uploads folder at ${LOCAL_DIR}. Nothing to do.`)
    return
  }

  const files = fs.readdirSync(LOCAL_DIR, { withFileTypes: true })
    .filter((d) => d.isFile() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort()

  let toUpload = 0
  let present = 0
  let uploaded = 0
  for (const name of files) {
    const full = path.join(LOCAL_DIR, name)
    const contentType = CONTENT_TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream'
    const sizeKb = Math.ceil(fs.statSync(full).size / 1024)

    const inS3 = await existsOrUnknown(name)
    if (inS3 === true) {
      present++
      console.log(`  already in S3   ${name}`)
      continue
    }
    toUpload++
    const note = inS3 === null ? '  [could not check S3; uploading again is harmless]' : ''
    if (!APPLY) {
      console.log(`  would upload    ${name}  (${contentType}, ${sizeKb} KB)${note}`)
      continue
    }
    await storage.putFile(name, fs.readFileSync(full), contentType)
    uploaded++
    console.log(`  uploaded        ${name}  (${contentType}, ${sizeKb} KB)`)
  }

  console.log(`\n${files.length} local file(s): ${present} already in S3, ` +
    (APPLY ? `${uploaded} uploaded.` : `${toUpload} to upload.`))
}

main().catch((err) => {
  console.error(err.message || err)
  process.exitCode = 1
})
