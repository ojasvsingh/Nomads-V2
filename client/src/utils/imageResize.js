// Prepares a photo for upload: decoded with its camera rotation applied,
// scaled down to at most MAX_SIZE px on the long side, and re-encoded as a
// JPEG. Drawing to a canvas and re-encoding drops all metadata (EXIF, GPS).

const MAX_SIZE = 2560
const QUALITY = 0.85

export class UnreadablePhotoError extends Error {
  constructor(name) {
    super(`The browser couldn't read ${name}`)
    this.name = 'UnreadablePhotoError'
  }
}

// Decodes the file with EXIF orientation applied. Returns { source, width,
// height, release }. Throws UnreadablePhotoError if the browser can't decode
// it (e.g. HEIC outside Safari).
async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() }
    } catch {
      // fall through to <img>
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    // <img> applies EXIF orientation by default (image-orientation: from-image).
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) }
  } catch {
    URL.revokeObjectURL(url)
    throw new UnreadablePhotoError(file.name)
  }
}

export async function resizeForUpload(file, { maxSize = MAX_SIZE, quality = QUALITY } = {}) {
  const { source, width, height, release } = await decode(file)
  try {
    if (!width || !height) throw new UnreadablePhotoError(file.name)
    const scale = Math.min(1, maxSize / Math.max(width, height))
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))

    const canvas = typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement('canvas'), { width: w, height: h })
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff' // JPEG has no transparency
    ctx.fillRect(0, 0, w, h)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, w, h)

    const blob = canvas.convertToBlob
      ? await canvas.convertToBlob({ type: 'image/jpeg', quality })
      : await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (!blob) throw new UnreadablePhotoError(file.name)
    // A generic name, so the original filename isn't uploaded either.
    return new File([blob], 'photo.jpg', { type: 'image/jpeg' })
  } finally {
    release()
  }
}
