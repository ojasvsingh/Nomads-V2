// The only module that knows where photos live.
//
// Photos are stored in a private S3 bucket under their bare filename
// (e.g. "3f2a...-....jpg"), and that filename is what the database stores.
// Everything that leaves the API is a presigned GET link valid for 1 hour.

const path = require('path')
const crypto = require('crypto')
const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3')
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner')
const { createPresignedPost } = require('@aws-sdk/s3-presigned-post')

// Access keys are not required: on AWS Lambda the SDK uses the function's
// role, and locally it reads AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY.
const REQUIRED_ENV = ['AWS_REGION', 'S3_BUCKET']
const missing = REQUIRED_ENV.filter((name) => !process.env[name])
if (missing.length) {
  throw new Error(
    `Photo storage is not configured. Missing environment variable(s): ${missing.join(', ')}. ` +
    'Set them in server/.env.'
  )
}

const REGION = process.env.AWS_REGION
const BUCKET = process.env.S3_BUCKET
const URL_TTL_SECONDS = 60 * 60
// Direct browser uploads (presigned POST): resized JPEGs only, up to 10 MB,
// and the permission must be used within 5 minutes.
const UPLOAD_MAX_BYTES = 10 * 1024 * 1024
const UPLOAD_TTL_SECONDS = 5 * 60
const UPLOAD_CONTENT_TYPE = 'image/jpeg'
// Links from before the move to S3 looked like http://host/uploads/<filename>.
const LEGACY_PREFIX = '/uploads/'

// Credentials come from the AWS SDK's default chain: the Lambda function's
// role in production, or AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY locally.
const s3 = new S3Client({ region: REGION })

// Permission for the browser to upload one photo straight to S3, under a new
// random filename. S3 itself enforces the rules signed into it: this exact
// key, Content-Type image/jpeg, at most 10 MB, within 5 minutes.
// Returns { filename, url, fields, viewUrl }: POST a multipart form to `url`
// with every field in `fields` and then the file as `file`. viewUrl is a
// normal (1 hour) viewing link for once the upload has finished.
async function createUploadPermission() {
  const filename = `${crypto.randomUUID()}.jpg`
  const { url, fields } = await createPresignedPost(s3, {
    Bucket: BUCKET,
    Key: filename,
    Fields: { 'Content-Type': UPLOAD_CONTENT_TYPE },
    Conditions: [
      ['eq', '$Content-Type', UPLOAD_CONTENT_TYPE],
      ['content-length-range', 1, UPLOAD_MAX_BYTES]
    ],
    Expires: UPLOAD_TTL_SECONDS
  })
  return { filename, url, fields, viewUrl: await toUrl(filename) }
}

// Stores a file under an exact filename (used by the local -> S3 copy script).
async function putFile(filename, buffer, contentType) {
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: filename,
    Body: buffer,
    ContentType: contentType || 'application/octet-stream'
  }))
}

async function exists(filename) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: filename }))
    return true
  } catch (err) {
    if (err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404) return false
    throw err
  }
}

// filename -> presigned link (1 hour). Old /uploads links and our own
// presigned links are reduced to a filename first; links to other sites are
// returned unchanged.
async function toUrl(value) {
  if (!value) return value
  const filename = toFilename(value)
  if (isFullUrl(filename)) return filename
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: filename }), { expiresIn: URL_TTL_SECONDS })
}

// Any form of a photo link -> filename. Handles:
//   - a bare filename (returned as is)
//   - presigned or plain links to our bucket, expired or not, in either
//     virtual-hosted (bucket.s3.region.amazonaws.com/key) or path style
//     (s3.region.amazonaws.com/bucket/key); the query string is ignored
//   - old local links (http://host/uploads/<filename>)
// Anything else (empty values, links to other sites) is returned unchanged.
function toFilename(value) {
  if (!value || typeof value !== 'string') return value
  if (!isFullUrl(value)) return path.basename(value)

  let url
  try {
    url = new URL(value)
  } catch {
    return value
  }
  const host = url.hostname.toLowerCase()
  const pathname = url.pathname

  let key = null
  if (isOurVirtualHost(host)) {
    key = pathname.slice(1)
  } else if (isS3PathStyleHost(host) && pathname.startsWith(`/${BUCKET}/`)) {
    key = pathname.slice(BUCKET.length + 2)
  } else if (pathname.startsWith(LEGACY_PREFIX)) {
    key = pathname.slice(LEGACY_PREFIX.length)
  }
  if (!key) return value

  try {
    key = decodeURIComponent(key)
  } catch {
    return value
  }
  // Our keys are flat filenames.
  if (!key || key.includes('/')) return value
  return key
}

// True for a link that carries an S3 signature, from any bucket.
function isPresignedUrl(value) {
  if (!isFullUrl(value)) return false
  try {
    const params = new URL(value).searchParams
    return params.has('X-Amz-Signature') || params.has('Signature')
  } catch {
    return false
  }
}

// True for a bare filename exactly as createUploadPermission() creates them
// ("<uuid>.<ext>"), and nothing else: no URLs, paths or other names.
const UPLOAD_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]{1,8})?$/
function isUploadFilename(value) {
  return typeof value === 'string' && UPLOAD_NAME_RE.test(value)
}

function isFullUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value)
}

function isOurVirtualHost(host) {
  const b = BUCKET.toLowerCase()
  return (
    host === `${b}.s3.${REGION}.amazonaws.com` ||
    host === `${b}.s3-${REGION}.amazonaws.com` ||
    host === `${b}.s3.amazonaws.com` ||
    host === `${b}.s3.dualstack.${REGION}.amazonaws.com`
  )
}

function isS3PathStyleHost(host) {
  return (
    host === `s3.${REGION}.amazonaws.com` ||
    host === `s3-${REGION}.amazonaws.com` ||
    host === 's3.amazonaws.com' ||
    host === `s3.dualstack.${REGION}.amazonaws.com`
  )
}

module.exports = {
  createUploadPermission,
  putFile, // used by scripts/upload-photos-to-s3.js
  exists, //  used by scripts/upload-photos-to-s3.js
  toUrl,
  toFilename,
  isPresignedUrl,
  isUploadFilename,
  UPLOAD_MAX_BYTES
}
