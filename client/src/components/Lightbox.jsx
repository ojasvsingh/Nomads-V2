import { useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import './Lightbox.css'

// Full-screen photo viewer.
//   photos      array of image URLs
//   startIndex  photo to open on
//   onClose     called when the viewer should close
//   alt         optional text used for each photo's alt ("<alt> photo 2")
//   caption     optional (index) => text shown under the photo
//   fallback    optional (index) => text shown instead of a photo the browser
//               can't display (e.g. HEIC); without it a broken image shows as is
export default function Lightbox({ photos, startIndex = 0, onClose, alt = '', caption, fallback }) {
  const count = photos.length
  const [index, setIndex] = useState(() => clamp(startIndex, count))
  const [failed, setFailed] = useState({}) // index -> true when the image couldn't load
  const closeRef = useRef(null)

  const prev = useCallback(() => setIndex((i) => (i - 1 + count) % count), [count])
  const next = useCallback(() => setIndex((i) => (i + 1) % count), [count])

  // Keyboard: Escape closes, arrow keys change photos.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft' && count > 1) prev()
      else if (e.key === 'ArrowRight' && count > 1) next()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, prev, next, count])

  // Lock page scroll while open, and return focus to whatever opened us.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    const previousFocus = document.activeElement
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    return () => {
      document.body.style.overflow = previousOverflow
      previousFocus?.focus?.()
    }
  }, [])

  if (count === 0) return null

  // Only clicks on the dark background itself close the viewer.
  const handleBackdropClick = (e) => {
    if (e.target === e.currentTarget) onClose()
  }

  const label = alt ? `${alt} photo ${index + 1}` : `Photo ${index + 1}`
  const captionText = caption ? caption(index) : null

  const image = fallback && failed[index] ? (
    <div className="lightbox-fallback" role="img" aria-label={label}>
      <p>This photo can't be shown in your browser.</p>
      <p className="lightbox-fallback-name">{fallback(index)}</p>
    </div>
  ) : (
    <img
      key={index}
      className="lightbox-image"
      src={photos[index]}
      alt={label}
      onError={fallback ? () => setFailed((f) => ({ ...f, [index]: true })) : undefined}
    />
  )

  return createPortal(
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="Photo viewer"
      onClick={handleBackdropClick}
    >
      {captionText ? (
        <figure className="lightbox-figure">
          {image}
          <figcaption className="lightbox-caption">{captionText}</figcaption>
        </figure>
      ) : image}

      <button ref={closeRef} type="button" className="lightbox-btn lightbox-close" onClick={onClose} aria-label="Close photo viewer">
        ×
      </button>

      {count > 1 && (
        <>
          <button type="button" className="lightbox-btn lightbox-prev" onClick={prev} aria-label="Previous photo">
            ‹
          </button>
          <button type="button" className="lightbox-btn lightbox-next" onClick={next} aria-label="Next photo">
            ›
          </button>
          <p className="lightbox-counter" aria-live="polite">
            {index + 1} / {count}
          </p>
        </>
      )}
    </div>,
    document.body
  )
}

function clamp(i, count) {
  if (!count) return 0
  return Math.min(Math.max(0, i), count - 1)
}
