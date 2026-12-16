import { useState, useRef, useEffect, useMemo } from 'react'
import exifr from 'exifr'
import { groupPhotos, pickTakenAt, pickLocation, formatCoords, roundCoords, placeKey } from '../utils/photoGrouping'
import { formatDate } from '../utils/dates'
import { alpha2ToAlpha3, getFlagEmoji, getCountryName } from '../utils/countries'
import { reversePlaces } from '../api/places'
import './TripImport.css'

const MAX_PHOTOS = 100
const READ_CONCURRENCY = 4
// Places per request. The server looks up about one new place per second,
// so small batches let names appear as they arrive.
const PLACE_BATCH = 10

// Raw values only: dates stay as the camera wrote them, with no time zone
// conversion. Only the blocks that hold capture dates and GPS are read.
const EXIF_OPTIONS = {
  reviveValues: false,
  tiff: true,
  exif: true,
  gps: true,
  ifd1: false,
  interop: false,
  xmp: false,
  icc: false,
  iptc: false,
  jfif: false,
  ihdr: false
}

// Some browsers report HEIC files with an empty type, so fall back to the extension.
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|heic|heif|avif|tiff?|bmp|dng)$/i
const isImage = (file) => file.type.startsWith('image/') || IMAGE_EXT.test(file.name)

export default function TripImport() {
  const [photos, setPhotos] = useState([]) // [{ id, name, url, takenAt, location }]
  const [progress, setProgress] = useState(null) // { done, total } while reading
  const [notice, setNotice] = useState(null)
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef(null)
  const runRef = useRef(0)
  const urlsRef = useRef([])
  // Place lookups by placeKey: { status: 'loading' | 'done' | 'failed', place }
  const [places, setPlaces] = useState({})
  const placeRunRef = useRef(0)

  // Release every thumbnail URL from the current batch.
  const releaseUrls = () => {
    urlsRef.current.forEach((url) => URL.revokeObjectURL(url))
    urlsRef.current = []
  }

  // On leaving the page: release thumbnails and stop any read in progress.
  useEffect(() => () => {
    runRef.current++
    releaseUrls()
  }, [])

  const handleFiles = async (fileList) => {
    const all = Array.from(fileList || [])
    const images = all.filter(isImage)
    if (images.length === 0) {
      setNotice(all.length ? 'None of those files are images.' : null)
      return
    }

    const messages = []
    if (images.length < all.length) messages.push(`Skipped ${all.length - images.length} file(s) that aren't images.`)
    if (images.length > MAX_PHOTOS) messages.push(`Only the first ${MAX_PHOTOS} of ${images.length} photos were used.`)
    setNotice(messages.join(' ') || null)

    const files = images.slice(0, MAX_PHOTOS)
    const run = ++runRef.current
    releaseUrls()
    setPhotos([])
    setProgress({ done: 0, total: files.length })

    const results = new Array(files.length)
    let next = 0
    let done = 0
    const worker = async () => {
      while (next < files.length) {
        const i = next++
        const file = files[i]
        let exif = null
        try {
          exif = await exifr.parse(file, EXIF_OPTIONS)
        } catch {
          // Unsupported format or no metadata: the photo just has no date/GPS.
        }
        if (run !== runRef.current) return
        const url = URL.createObjectURL(file)
        urlsRef.current.push(url)
        results[i] = {
          id: `${i}-${file.name}`,
          name: file.name,
          url,
          takenAt: pickTakenAt(exif),
          location: pickLocation(exif)
        }
        done++
        setProgress({ done, total: files.length })
      }
    }
    await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, files.length) }, worker))
    if (run !== runRef.current) return

    setPhotos(results)
    setProgress(null)
  }

  const reset = () => {
    runRef.current++
    releaseUrls()
    setPhotos([])
    setProgress(null)
    setNotice(null)
  }

  const { groups, unsorted } = useMemo(() => groupPhotos(photos), [photos])

  // Looks up place names for the given keys, in small batches. Only rounded
  // coordinates are sent. Results from an older batch of photos are ignored.
  const lookUpPlaces = async (keys, run) => {
    setPlaces((prev) => {
      const next = { ...prev }
      keys.forEach((k) => { next[k] = { status: 'loading' } })
      return next
    })
    for (let i = 0; i < keys.length; i += PLACE_BATCH) {
      const batch = keys.slice(i, i + PLACE_BATCH)
      const coords = batch.map((k) => {
        const [lat, lon] = k.split(',').map(Number)
        return { lat, lon }
      })
      let results
      try {
        results = (await reversePlaces(coords)).data.results
      } catch {
        results = batch.map(() => null)
      }
      if (run !== placeRunRef.current) return
      setPlaces((prev) => {
        const next = { ...prev }
        batch.forEach((k, j) => {
          next[k] = results[j] ? { status: 'done', place: results[j] } : { status: 'failed' }
        })
        return next
      })
    }
  }

  // New groups: look up every distinct place once.
  useEffect(() => {
    const run = ++placeRunRef.current
    setPlaces({})
    const keys = [...new Set(groups.filter((g) => g.center).map((g) => placeKey(g.center)))]
    if (keys.length) lookUpPlaces(keys, run)
    return () => { placeRunRef.current++ }
  }, [groups])

  const retryPlace = (key) => lookUpPlaces([key], placeRunRef.current)
  const findingPlaces = Object.values(places).some((p) => p.status === 'loading')
  const anyPlaces = groups.some((g) => g.center)
  const reading = progress !== null
  const guessedCount = groups.reduce((n, g) => n + g.photos.filter((p) => p.locationGuessed).length, 0)

  const onDrop = (e) => {
    e.preventDefault()
    setDragging(false)
    if (!reading) handleFiles(e.dataTransfer.files)
  }

  return (
    <div className="page trip-import-page">
      <header className="trip-import-header">
        <h1>Import a Trip from Photos</h1>
        <p className="trip-import-subtitle">
          Pick up to {MAX_PHOTOS} photos and we'll sort them into stops by day and place, using the date and
          location your camera saved. This is only a preview: nothing is uploaded or saved.
        </p>
      </header>

      {photos.length === 0 && !reading && (
        <div
          className={`card trip-import-drop${dragging ? ' dragging' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <p className="trip-import-drop-title">Drag photos here</p>
          <p className="trip-import-drop-hint">or</p>
          <button type="button" className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
            Choose Photos
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.heic,.heif"
            multiple
            onChange={(e) => { handleFiles(e.target.files); e.target.value = '' }}
            hidden
          />
        </div>
      )}

      {notice && <p className="trip-import-notice">{notice}</p>}

      {reading && (
        <div className="card trip-import-progress" role="status">
          <p>Reading photo details… {progress.done} / {progress.total}</p>
          <progress value={progress.done} max={progress.total} />
        </div>
      )}

      {photos.length > 0 && (
        <>
          <div className="trip-import-summary">
            <p>
              {photos.length} {photos.length === 1 ? 'photo' : 'photos'} · {groups.length}{' '}
              {groups.length === 1 ? 'stop' : 'stops'}
              {unsorted.length > 0 && ` · ${unsorted.length} unsorted`}
              {guessedCount > 0 && ` · ${guessedCount} with a guessed location`}
              {findingPlaces && ' · Finding places…'}
            </p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={reset}>
              Choose Different Photos
            </button>
          </div>

          {groups.length === 0 && (
            <p className="trip-import-empty">None of these photos have a date, so they couldn't be grouped.</p>
          )}

          <div className="trip-import-groups">
            {groups.map((group) => (
              <section key={group.id} className="card trip-import-group">
                <header className="trip-import-group-header">
                  <div>
                    <h2>{formatDate(`${group.day}T00:00:00Z`, { weekday: 'short', year: 'numeric', month: 'long', day: 'numeric' })}</h2>
                    <p className="trip-import-group-meta">
                      {group.placeKnown ? (
                        <PlaceLabel
                          coords={group.center}
                          lookup={places[placeKey(group.center)]}
                          onRetry={() => retryPlace(placeKey(group.center))}
                        />
                      ) : 'Unknown place'}
                      {' · '}
                      {group.startTime === group.endTime ? group.startTime : `${group.startTime}–${group.endTime}`}
                    </p>
                  </div>
                  <span className="trip-import-count">
                    {group.photos.length} {group.photos.length === 1 ? 'photo' : 'photos'}
                  </span>
                </header>
                <PhotoGrid photos={group.photos} />
              </section>
            ))}
          </div>

          {anyPlaces && (
            <p className="trip-import-credit">
              Place names ©{' '}
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
                OpenStreetMap contributors
              </a>
            </p>
          )}

          {unsorted.length > 0 && (
            <section className="card trip-import-group trip-import-unsorted">
              <header className="trip-import-group-header">
                <div>
                  <h2>Unsorted</h2>
                  <p className="trip-import-group-meta">No date found in these photos</p>
                </div>
                <span className="trip-import-count">
                  {unsorted.length} {unsorted.length === 1 ? 'photo' : 'photos'}
                </span>
              </header>
              <PhotoGrid photos={unsorted} />
            </section>
          )}
        </>
      )}
    </div>
  )
}

// Place name for a group: flag, city and country once found; otherwise the
// rounded coordinates, with a retry button if the lookup failed.
function PlaceLabel({ coords, lookup, onRetry }) {
  const coordText = formatCoords(roundCoords(coords))

  if (!lookup || lookup.status === 'loading') {
    return <span className="trip-import-place-pending">{coordText} · Finding places…</span>
  }
  if (lookup.status === 'failed') {
    return (
      <span className="trip-import-place-failed">
        {coordText}
        <button type="button" className="trip-import-retry" onClick={onRetry} aria-label={`Retry finding the place at ${coordText}`}>
          Retry
        </button>
      </span>
    )
  }

  const { city, country, countryCode } = lookup.place
  const alpha3 = alpha2ToAlpha3(countryCode)
  const countryName = alpha3 ? getCountryName(alpha3) : country
  if (!city && !countryName) return <span>{coordText}</span>
  return (
    <span className="trip-import-place" title={coordText}>
      {alpha3 && <span className="trip-import-flag" aria-hidden="true">{getFlagEmoji(alpha3)} </span>}
      {[city, countryName].filter(Boolean).join(', ')}
    </span>
  )
}

function PhotoGrid({ photos }) {
  return (
    <ul className="trip-import-thumbs">
      {photos.map((photo) => (
        <li key={photo.id} className="trip-import-thumb" title={photo.name}>
          <Thumb photo={photo} />
          {photo.takenAt && <span className="trip-import-time">{photo.takenAt.time}</span>}
          {photo.locationGuessed && <span className="trip-import-guessed">Location guessed</span>}
        </li>
      ))}
    </ul>
  )
}

// Some formats (e.g. HEIC outside Safari) can't be shown by the browser.
function Thumb({ photo }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <div className="trip-import-thumb-fallback">{photo.name}</div>
  return <img src={photo.url} alt={photo.name} loading="lazy" decoding="async" onError={() => setFailed(true)} />
}
