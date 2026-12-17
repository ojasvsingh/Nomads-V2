// The one way photos are uploaded: each is resized in the browser, then sent
// straight to S3 with a short-lived permission from our server. Our server
// never receives the photo itself.

import { resizeForUpload } from './imageResize'
import { requestUploadPermissions } from '../api/uploads'

const PERMISSIONS_PER_REQUEST = 10 // the server's limit
const CONCURRENCY = 3
const MAX_BYTES = 10 * 1024 * 1024 // must match the server's upload policy

// Thrown when photos can't be uploaded. `kind`:
//   'unreadable'  the browser couldn't read these photos (e.g. HEIC outside
//                 Safari); `files` lists them
//   'upload'      a permission request or an upload failed
export class PhotoUploadError extends Error {
  constructor(kind, message, { files = [], cause } = {}) {
    super(message)
    this.name = 'PhotoUploadError'
    this.kind = kind
    this.files = files
    this.cause = cause
  }
}

// Uploads photos and resolves to [{ filename, url }] in the same order as
// `files` (filename to save, url to show it now).
//
// Options:
//   onProgress(done, total)    after each photo finishes
//   onUploaded(index, result)  as each photo finishes, so a caller can keep
//                              partial progress even if the whole call fails
//   resized                    a WeakMap the caller keeps across calls, so a
//                              photo is never resized twice (e.g. on retry)
//
// Every photo is tried. If any couldn't be read, it throws 'unreadable'
// listing them (the others are still uploaded). After the first upload
// failure no new uploads start, and it throws 'upload'.
export async function uploadPhotos(files, { onProgress, onUploaded, resized = new WeakMap() } = {}) {
  const list = Array.from(files || [])
  const results = new Array(list.length)
  const unreadable = []
  let failure = null
  let done = 0

  // Permissions are fetched in groups of up to 10, only as they're needed,
  // so none sit around long enough to expire (they last 5 minutes).
  const pool = []
  let requested = 0 // permissions asked for so far
  let pending = null
  const nextPermission = async () => {
    while (pool.length === 0) {
      if (!pending) {
        // Enough for every photo still to upload (unreadable ones need none).
        const stillNeeded = list.length - unreadable.length - requested
        const count = Math.min(PERMISSIONS_PER_REQUEST, Math.max(1, stillNeeded))
        requested += count
        pending = requestUploadPermissions(count)
          .then((res) => { pool.push(...res.data.uploads) })
          .finally(() => { pending = null })
      }
      await pending
    }
    return pool.shift()
  }

  let next = 0
  const worker = async () => {
    while (next < list.length && !failure) {
      const index = next++
      const file = list[index]

      let jpeg = resized.get(file)
      if (!jpeg) {
        try {
          jpeg = await resizeForUpload(file)
        } catch {
          unreadable.push(file)
          continue
        }
        resized.set(file, jpeg)
      }
      if (jpeg.size > MAX_BYTES) {
        failure ??= new PhotoUploadError('upload', `"${file.name}" is still over 10 MB after resizing, so it can't be uploaded.`)
        break
      }

      try {
        const permission = await nextPermission()
        await sendToS3(permission, jpeg)
        results[index] = { filename: permission.filename, url: permission.viewUrl }
        done++
        onUploaded?.(index, results[index])
        onProgress?.(done, list.length)
      } catch (err) {
        failure ??= err instanceof PhotoUploadError ? err : new PhotoUploadError('upload', uploadMessage(err), { cause: err })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker))

  if (unreadable.length) {
    const names = unreadable.map((f) => `"${f.name}"`).join(', ')
    throw new PhotoUploadError(
      'unreadable',
      unreadable.length === 1
        ? `Your browser couldn't read ${names}. Try a JPEG or PNG copy of it, or remove it.`
        : `Your browser couldn't read ${unreadable.length} photos: ${names}. Try JPEG or PNG copies, or remove them.`,
      { files: unreadable }
    )
  }
  if (failure) throw failure
  return results
}

// The upload itself. Plain fetch, not our API client, so our login token is
// never sent to S3. Any non-success response is a failure.
async function sendToS3({ url, fields }, jpeg) {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  form.append('file', jpeg, 'photo.jpg') // the file must come last
  let res
  try {
    res = await fetch(url, { method: 'POST', body: form, credentials: 'omit' })
  } catch (err) {
    throw new PhotoUploadError('upload', "Couldn't reach the photo storage. Check your connection and try again.", { cause: err })
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    const code = text.match(/<Code>([^<]+)<\/Code>/)?.[1]
    throw new PhotoUploadError('upload', s3Message(res.status, code))
  }
}

function s3Message(status, code) {
  if (code === 'EntityTooLarge') return 'A photo was too large to upload, even after resizing.'
  if (code === 'AccessDenied' && status === 403) return 'The photo storage refused the upload. The permission may have expired; please try again.'
  return `The photo upload failed (${code || `error ${status}`}). Please try again.`
}

function uploadMessage(err) {
  if (err?.response?.data?.error) return err.response.data.error // our server explained it
  if (err?.response) return "Couldn't prepare the photo upload. Please try again."
  return "Couldn't reach the server to upload photos. Check your connection and try again."
}
