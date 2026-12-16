import { useState, useRef, useEffect, useCallback } from 'react'
import { useBlocker, useNavigate } from 'react-router-dom'
import exifr from 'exifr'
import { groupPhotos, pickTakenAt, pickLocation, formatCoords, roundCoords } from '../utils/photoGrouping'
import {
  createDraft, applyPlaces, updateTrip, updateMemory, deleteMemory, movePhoto, removePhoto,
  findIssues, photosInTrip, buildImportPayload, NEW_MEMORY, UNSORTED
} from '../utils/tripDraft'
import { resizeForUpload } from '../utils/imageResize'
import { uploadPhotos } from '../api/memories'
import { importTrip } from '../api/trips'
import { formatDate } from '../utils/dates'
import { COUNTRY_LIST, alpha2ToAlpha3, getFlagEmoji, getCountryName } from '../utils/countries'
import { reversePlaces } from '../api/places'
import CountryMultiSelect from '../components/CountryMultiSelect'
import Lightbox from '../components/Lightbox'
import ChoiceDialog from '../components/ChoiceDialog'
import './TripImport.css'

const MAX_PHOTOS = 100
const READ_CONCURRENCY = 4
// Places per request. The server looks up about one new place per second,
// so small batches let names appear as they arrive.
const PLACE_BATCH = 10
// Photos uploaded at the same time while saving.
const UPLOAD_CONCURRENCY = 3
const LEAVE_WARNING = 'Leave this page? Your trip draft will be lost.'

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

// Today in the user's own calendar, as 'YYYY-MM-DD'.
function localToday() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export default function TripImport() {
  const [draft, setDraft] = useState(null)
  const [progress, setProgress] = useState(null) // { done, total } while reading
  const [notice, setNotice] = useState(null)
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef(null)
  const runRef = useRef(0)
  const urlsRef = useRef([])

  // Place lookups by placeKey: { status: 'loading' | 'done' | 'failed', place }
  const [places, setPlaces] = useState({})
  const placesRef = useRef({})
  const placeRunRef = useRef(0)
  const requestedRef = useRef(new Set())

  // Open photo viewer: { from: memory id or UNSORTED, index }. Kept apart from
  // the draft, so opening and closing it never touches any edits.
  const [viewer, setViewer] = useState(null)

  // Saving. save: { phase: 'uploading' | 'saving', done, total } while it runs.
  const navigate = useNavigate()
  const [save, setSave] = useState(null)
  const [saveError, setSaveError] = useState(null)
  const [unreadable, setUnreadable] = useState([]) // photo ids the browser couldn't decode
  const uploadedRef = useRef(new Map()) // photoId -> uploaded filename; kept across retries
  const savingRef = useRef(false) // guards against double saves
  const savedRef = useRef(false) // once saved, leaving needs no warning
  const saving = save !== null
  // Saving a public trip: ask whether its (new, private) memories should be public too.
  const [askPublic, setAskPublic] = useState(false)

  // ---------- leaving the page ----------

  // In-app navigation (links, back/forward).
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    draft !== null && !savedRef.current && currentLocation.pathname !== nextLocation.pathname
  )
  useEffect(() => {
    if (blocker.state !== 'blocked') return
    if (window.confirm(LEAVE_WARNING)) blocker.proceed()
    else blocker.reset()
  }, [blocker])

  // Refresh, closing the tab, or typing a new address.
  useEffect(() => {
    if (draft === null) return
    const onBeforeUnload = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [draft === null]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- reading photos ----------

  const releaseUrls = () => {
    urlsRef.current.forEach((url) => URL.revokeObjectURL(url))
    urlsRef.current = []
  }

  // On leaving the page: release thumbnails and stop any work in progress.
  useEffect(() => () => {
    runRef.current++
    placeRunRef.current++
    releaseUrls()
  }, [])

  const clearPlaces = () => {
    placeRunRef.current++
    requestedRef.current = new Set()
    placesRef.current = {}
    setPlaces({})
  }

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
    clearPlaces()
    resetSave()
    setDraft(null)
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
        // The original File, taken time and location stay with the photo
        // for the save step.
        results[i] = {
          id: `${i}-${file.name}`,
          file,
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

    const { groups, unsorted } = groupPhotos(results)
    setDraft(createDraft(groups, unsorted))
    setProgress(null)
  }

  const startOver = () => {
    if (draft && !window.confirm('Choose different photos? Your trip draft will be lost.')) return
    runRef.current++
    releaseUrls()
    clearPlaces()
    resetSave()
    setDraft(null)
    setProgress(null)
    setNotice(null)
  }

  // ---------- saving ----------

  const resetSave = () => {
    uploadedRef.current = new Map()
    setSaveError(null)
    setUnreadable([])
  }

  // Uploads every photo in a memory (Unsorted is left out), then creates the
  // trip in one request. Photos already uploaded are skipped on a retry.
  // The Save button: a public trip first asks about its memories.
  const requestSave = () => {
    if (savingRef.current || !draft || findIssues(draft, localToday()).length > 0) return
    if (draft.trip.isPublic && draft.memories.length > 0) setAskPublic(true)
    else handleSave(false)
  }

  const handleSave = async (makeMemoriesPublic) => {
    setAskPublic(false)
    if (savingRef.current || !draft || findIssues(draft, localToday()).length > 0) return
    savingRef.current = true
    const snapshot = draft // editing is locked while saving, so this stays current
    setSaveError(null)
    setUnreadable([])

    const ids = snapshot.memories.flatMap((m) => m.photoIds)
    const todo = ids.filter((id) => !uploadedRef.current.has(id))
    let done = ids.length - todo.length
    setSave({ phase: 'uploading', done, total: ids.length })

    try {
      const bad = []
      let failure = null
      let next = 0
      const worker = async () => {
        while (next < todo.length && !failure) {
          const id = todo[next++]
          let file
          try {
            file = await resizeForUpload(snapshot.photos[id].file)
          } catch {
            bad.push(id)
            continue
          }
          try {
            const res = await uploadPhotos([file])
            uploadedRef.current.set(id, res.data.filenames[0])
            done++
            setSave({ phase: 'uploading', done, total: ids.length })
          } catch (err) {
            failure = failure || err
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, todo.length) }, worker))

      if (bad.length) {
        setUnreadable(bad)
        setSaveError(
          `Your browser couldn't read ${plural(bad.length, 'photo')}. Remove ${bad.length === 1 ? 'it' : 'them'} below, then save again.`
        )
        return
      }
      if (failure) {
        setSaveError(
          `${failure.response?.data?.error || "Couldn't upload all the photos. Check your connection."} ` +
          `${plural(done, 'photo')} of ${ids.length} uploaded; retrying skips those.`
        )
        return
      }

      setSave({ phase: 'saving', done, total: ids.length })
      const res = await importTrip(buildImportPayload(snapshot, placesRef.current, uploadedRef.current, makeMemoriesPublic))
      savedRef.current = true
      navigate(`/trips/${res.data.id}`)
    } catch (err) {
      setSaveError(err.response?.data?.error || "Couldn't save the trip. Check your connection and try again.")
    } finally {
      if (!savedRef.current) {
        savingRef.current = false
        setSave(null)
      }
    }
  }

  const removeUnreadable = (id) => {
    change((d) => removePhoto(d, id))
    setUnreadable((list) => list.filter((x) => x !== id))
  }

  // ---------- place names ----------

  // Only rounded coordinates are sent. Results for an older set of photos are ignored.
  const lookUpPlaces = useCallback(async (keys) => {
    const run = placeRunRef.current
    keys.forEach((k) => requestedRef.current.add(k))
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
  }, [])

  // Look up any memory place not asked about yet (including new memories).
  useEffect(() => {
    if (!draft) return
    const keys = [...new Set(draft.memories.map((m) => m.placeKey).filter(Boolean))]
      .filter((k) => !requestedRef.current.has(k))
    if (keys.length) lookUpPlaces(keys)
  }, [draft, lookUpPlaces])

  // As names arrive, fill in titles, countries and the trip name, but never
  // anything the user edited (applyPlaces checks that).
  useEffect(() => {
    placesRef.current = places
    setDraft((d) => (d ? applyPlaces(d, places) : d))
  }, [places])

  const retryPlace = (key) => {
    requestedRef.current.delete(key)
    lookUpPlaces([key])
  }

  // Every edit goes through here, so a new memory picks up a place name
  // that's already known.
  const change = (fn) => setDraft((d) => (d ? applyPlaces(fn(d), placesRef.current) : d))

  // ---------- render ----------

  const reading = progress !== null
  const today = localToday()
  const issues = draft ? findIssues(draft, today) : []
  const findingPlaces = Object.values(places).some((p) => p.status === 'loading')
  const anyPlaces = draft?.memories.some((m) => m.placeKey)

  // The viewer only steps through the photos of the section it was opened from.
  const viewerMemory = viewer && viewer.from !== UNSORTED ? draft?.memories.find((m) => m.id === viewer.from) : null
  const viewerIds = !viewer || !draft ? [] : viewer.from === UNSORTED ? draft.unsorted : viewerMemory?.photoIds || []
  const viewerPhotos = viewerIds.map((id) => draft.photos[id]).filter(Boolean)
  const openViewer = (from, index) => setViewer({ from, index })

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
          Pick up to {MAX_PHOTOS} photos and we'll turn them into a draft trip, with a memory for each day and
          place, using the date and location your camera saved. Nothing is uploaded or saved yet.
        </p>
      </header>

      {!draft && !reading && (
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

      {draft && (
        <>
          <div className="trip-import-summary">
            <p>
              {plural(Object.keys(draft.photos).length, 'photo')} · {plural(draft.memories.length, 'memory', 'memories')}
              {draft.unsorted.length > 0 && ` · ${draft.unsorted.length} unsorted`}
              {findingPlaces && ' · Finding places…'}
              {issues.length > 0 && (
                <> · <a href="#trip-draft-checklist" className="trip-draft-fix-link">{plural(issues.length, 'thing')} to fix</a></>
              )}
            </p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={startOver} disabled={saving}>
              Choose Different Photos
            </button>
          </div>

          {/* A disabled fieldset locks every field, menu and button inside while saving. */}
          <fieldset className="trip-draft-fieldset" disabled={saving}>
          <TripDetails draft={draft} issues={issues} change={change} />

          <h2 className="trip-draft-section-title">Memories</h2>
          {draft.memories.length === 0 && (
            <p className="trip-import-empty">
              No memories yet. Use “Move to… → New memory” on a photo below to start one.
            </p>
          )}
          <div className="trip-import-groups">
            {draft.memories.map((memory, index) => (
              <MemoryDraft
                key={memory.id}
                memory={memory}
                index={index}
                draft={draft}
                today={today}
                lookup={memory.placeKey ? places[memory.placeKey] : null}
                issues={issues.filter((i) => i.memoryId === memory.id)}
                change={change}
                onRetry={() => retryPlace(memory.placeKey)}
                onOpen={openViewer}
              />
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

          {draft.unsorted.length > 0 && (
            <section className="card trip-import-group trip-import-unsorted" aria-labelledby="unsorted-title">
              <header className="trip-import-group-header">
                <div>
                  <h2 id="unsorted-title">Unsorted</h2>
                  <p className="trip-import-group-meta">
                    These photos won't be part of the trip unless you move them into a memory.
                  </p>
                </div>
                <span className="trip-import-count">{plural(draft.unsorted.length, 'photo')}</span>
              </header>
              <PhotoGrid photoIds={draft.unsorted} from={UNSORTED} draft={draft} change={change} onOpen={openViewer} />
            </section>
          )}
          </fieldset>

          <Checklist
            draft={draft}
            issues={issues}
            save={save}
            saveError={saveError}
            unreadable={unreadable}
            onSave={requestSave}
            onRemoveUnreadable={removeUnreadable}
          />
        </>
      )}

      {askPublic && draft && (
        <ChoiceDialog
          title="Make memories public too?"
          message={`This trip has ${plural(draft.memories.length, 'private memory', 'private memories')}. Do you want to make ${draft.memories.length === 1 ? 'it' : 'them'} public as well?`}
          choices={[
            { value: 'all', label: 'Make all public', variant: 'primary' },
            { value: 'trip', label: 'Only the trip' }
          ]}
          onChoose={(choice) => handleSave(choice === 'all')}
          onCancel={() => setAskPublic(false)}
        />
      )}

      {viewerPhotos.length > 0 && (
        <Lightbox
          key={`${viewer.from}-${viewer.index}`}
          photos={viewerPhotos.map((p) => p.url)}
          startIndex={viewer.index}
          alt={viewer.from === UNSORTED ? 'Unsorted' : viewerMemory?.title || 'Memory'}
          caption={(i) => photoCaption(viewerPhotos[i])}
          fallback={(i) => viewerPhotos[i].name}
          onClose={() => setViewer(null)}
        />
      )}
    </div>
  )
}

// ---------- trip details ----------

function TripDetails({ draft, issues, change }) {
  const { trip } = draft
  const has = (field) => issues.some((i) => i.memoryId === null && i.field === field)
  return (
    <section className="card trip-draft-details" aria-labelledby="trip-details-title">
      <h2 id="trip-details-title" className="trip-draft-card-title">Trip Details</h2>
      <div className="field">
        <label htmlFor="trip-name">Trip Name</label>
        <input
          id="trip-name"
          value={trip.name}
          onChange={(e) => change((d) => updateTrip(d, 'name', e.target.value))}
          placeholder="Finding places…"
          aria-invalid={has('name')}
        />
      </div>
      <div className="field">
        <label>Countries</label>
        <CountryMultiSelect
          value={trip.countryCodes}
          onChange={(codes) => change((d) => updateTrip(d, 'countryCodes', codes))}
        />
      </div>
      <div className="trip-draft-row">
        <div className="field">
          <label htmlFor="trip-start">Start Date</label>
          <input
            id="trip-start"
            type="date"
            value={trip.startDate}
            onChange={(e) => change((d) => updateTrip(d, 'startDate', e.target.value))}
            aria-invalid={has('startDate')}
          />
        </div>
        <div className="field">
          <label htmlFor="trip-end">End Date</label>
          <input
            id="trip-end"
            type="date"
            value={trip.endDate}
            min={trip.startDate || undefined}
            onChange={(e) => change((d) => updateTrip(d, 'endDate', e.target.value))}
            aria-invalid={has('endDate')}
          />
        </div>
      </div>
      <label className="memory-form-toggle trip-draft-toggle">
        <input
          type="checkbox"
          checked={trip.isPublic}
          onChange={(e) => change((d) => updateTrip(d, 'isPublic', e.target.checked))}
        />
        Make this trip public
      </label>
    </section>
  )
}

// ---------- one draft memory ----------

function MemoryDraft({ memory, index, draft, today, lookup, issues, change, onRetry, onOpen }) {
  const id = memory.id
  const has = (field) => issues.some((i) => i.field === field)
  const set = (field) => (e) => change((d) => updateMemory(d, id, field, e.target.value))
  const times = memory.photoIds.map((pid) => draft.photos[pid]?.takenAt?.time).filter(Boolean)

  return (
    <section className="card trip-import-group trip-draft-memory" aria-label={memory.title || `Memory ${index + 1}`}>
      <header className="trip-import-group-header">
        <div>
          <p className="trip-import-group-meta">
            {memory.placeKey ? (
              <PlaceLabel placeKey={memory.placeKey} lookup={lookup} onRetry={onRetry} />
            ) : 'Unknown place'}
            {times.length > 0 && ` · ${times[0] === times[times.length - 1] ? times[0] : `${times[0]}–${times[times.length - 1]}`}`}
          </p>
        </div>
        <div className="trip-draft-memory-actions">
          <span className="trip-import-count">{plural(memory.photoIds.length, 'photo')}</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => change((d) => deleteMemory(d, id))}
            aria-label={`Delete memory ${memory.title || index + 1}. Its photos move to Unsorted.`}
          >
            Delete
          </button>
        </div>
      </header>

      {issues.length > 0 && (
        <ul className="trip-draft-issues">
          {issues.map((issue, i) => <li key={i}>{issue.message}</li>)}
        </ul>
      )}

      <div className="trip-draft-fields">
        <div className="field">
          <label htmlFor={`${id}-title`}>Title</label>
          <input
            id={`${id}-title`}
            value={memory.title}
            onChange={set('title')}
            placeholder={lookup?.status === 'loading' ? 'Finding places…' : 'Name this memory'}
            aria-invalid={has('title')}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-country`}>Country</label>
          <select id={`${id}-country`} value={memory.countryCode} onChange={set('countryCode')} aria-invalid={has('countryCode')}>
            <option value="">Select a country…</option>
            {COUNTRY_LIST.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-date`}>Date</label>
          <input id={`${id}-date`} type="date" value={memory.date} max={today} onChange={set('date')} aria-invalid={has('date')} />
        </div>
      </div>

      <div className="field">
        <label htmlFor={`${id}-description`}>Journal Entry</label>
        <textarea
          id={`${id}-description`}
          value={memory.description}
          onChange={set('description')}
          placeholder="What made this stop memorable?"
          rows={3}
        />
      </div>

      {memory.photoIds.length > 0
        ? <PhotoGrid photoIds={memory.photoIds} from={id} draft={draft} change={change} onOpen={onOpen} />
        : <p className="trip-import-empty">No photos in this memory.</p>}
    </section>
  )
}

// Flag, city and country once found; otherwise the rounded coordinates,
// with a retry button if the lookup failed.
function PlaceLabel({ placeKey, lookup, onRetry }) {
  const [lat, lon] = placeKey.split(',').map(Number)
  const coordText = formatCoords(roundCoords({ lat, lon }))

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

// ---------- photos ----------

const memoryLabel = (m, i) =>
  `${m.title.trim() || `Memory ${i + 1}`}${m.date ? ` · ${formatDate(`${m.date}T00:00:00Z`, { month: 'short', day: 'numeric' })}` : ''}`

// "Taken at 10:00 · Location guessed"
function photoCaption(photo) {
  const parts = [photo.takenAt ? `Taken at ${photo.takenAt.time}` : 'No time recorded']
  if (photo.locationGuessed) parts.push('Location guessed')
  return parts.join(' · ')
}

function PhotoGrid({ photoIds, from, draft, change, onOpen }) {
  const targets = draft.memories
    .map((m, i) => ({ value: m.id, label: memoryLabel(m, i) }))
    .filter((t) => t.value !== from)

  return (
    <ul className="trip-import-thumbs trip-draft-thumbs">
      {photoIds.map((pid, index) => {
        const photo = draft.photos[pid]
        if (!photo) return null
        return (
          <li key={pid} className="trip-draft-photo">
            {/* Only this button opens the viewer; the controls below are separate. */}
            <button
              type="button"
              className="trip-import-thumb trip-draft-thumb-btn"
              title={photo.name}
              onClick={() => onOpen(from, index)}
              aria-label={`View ${photo.name}${photo.takenAt ? `, taken at ${photo.takenAt.time}` : ''}${photo.locationGuessed ? ', location guessed' : ''}`}
            >
              <Thumb photo={photo} />
              {photo.takenAt && <span className="trip-import-time">{photo.takenAt.time}</span>}
              {photo.locationGuessed && <span className="trip-import-guessed">Location guessed</span>}
            </button>
            <div className="trip-draft-photo-controls">
              <select
                value=""
                onChange={(e) => e.target.value && change((d) => movePhoto(d, pid, e.target.value))}
                aria-label={`Move ${photo.name} to…`}
              >
                <option value="" disabled>Move to…</option>
                {targets.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                <option value={NEW_MEMORY}>New memory</option>
                {from !== UNSORTED && <option value={UNSORTED}>Unsorted (leave out)</option>}
              </select>
              <button
                type="button"
                className="trip-draft-remove"
                onClick={() => change((d) => removePhoto(d, pid))}
                aria-label={`Remove ${photo.name} from the import`}
              >
                ×
              </button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

// Some formats (e.g. HEIC outside Safari) can't be shown by the browser.
function Thumb({ photo }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <span className="trip-import-thumb-fallback">{photo.name}</span>
  return <img src={photo.url} alt={photo.name} loading="lazy" decoding="async" onError={() => setFailed(true)} />
}

// ---------- what still needs fixing ----------

function Checklist({ draft, issues, save, saveError, unreadable, onSave, onRemoveUnreadable }) {
  const inTrip = photosInTrip(draft)
  const saving = save !== null
  const label = !saving
    ? (saveError ? 'Retry Save' : 'Save Trip')
    : save.phase === 'uploading'
      ? `Uploading photos… ${save.done} / ${save.total}`
      : 'Saving trip…'
  return (
    <section id="trip-draft-checklist" className="card trip-draft-checklist" aria-labelledby="checklist-title">
      <h2 id="checklist-title" className="trip-draft-card-title">
        {issues.length ? `Before saving, fix ${plural(issues.length, 'thing')}` : 'Ready to save'}
      </h2>
      {issues.length > 0 ? (
        <ul className="trip-draft-issues">
          {issues.map((issue, i) => <li key={i}>{issue.message}</li>)}
        </ul>
      ) : (
        <p className="trip-draft-ok">Everything looks good.</p>
      )}
      <p className="trip-draft-save-note">
        {plural(inTrip, 'photo')} in {plural(draft.memories.length, 'memory', 'memories')} will be saved.
        {draft.unsorted.length > 0 && ` ${plural(draft.unsorted.length, 'unsorted photo')} will be left out.`}
      </p>
      {saveError && (
        <div className="trip-draft-save-error" role="alert">
          <p>{saveError}</p>
          {unreadable.length > 0 && (
            <ul>
              {unreadable.map((id) => draft.photos[id] && (
                <li key={id}>
                  <span>{draft.photos[id].name}</span>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => onRemoveUnreadable(id)}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="trip-draft-save">
        <button
          type="button"
          className="btn btn-primary"
          onClick={onSave}
          disabled={saving || issues.length > 0}
          aria-busy={saving}
        >
          {label}
        </button>
        {saving && save.phase === 'uploading' && (
          <progress className="trip-draft-save-progress" value={save.done} max={save.total} aria-label="Upload progress" />
        )}
        {!saving && issues.length > 0 && <span className="trip-draft-save-hint">Fix the items above to save.</span>}
      </div>
    </section>
  )
}
