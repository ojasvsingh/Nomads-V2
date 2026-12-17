import { useState, useRef, useEffect, useMemo } from 'react'
import { COUNTRY_LIST, getCountryName, getFlagEmoji } from '../utils/countries'
import { uploadPhotos } from '../utils/photoUpload'
import { readPhotoMetadata } from '../utils/photoMetadata'
import { formatCoords } from '../utils/photoGrouping'
import {
  mainPhotoPlace, earliestPhotoMoment, placeFromReverse, placeFromSearch, searchResultLabel
} from '../utils/memoryPlace'
import { reversePlaces, searchPlaces } from '../api/places'
import { getTrips } from '../api/trips'
import { formatDate } from '../utils/dates'
import './MemoryForm.css'

const TODAY = new Date().toISOString().split('T')[0]

// Today in the user's own calendar, as 'YYYY-MM-DD'.
function localToday() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// A saved memory's place, if it has one. Its country is the memory's.
function initialPlace(v) {
  if (v?.latitude == null || v?.longitude == null) return null
  return {
    latitude: v.latitude,
    longitude: v.longitude,
    city: v.city || null,
    countryCode: v.countryCode || null,
    country: v.countryCode ? getCountryName(v.countryCode) : null
  }
}

export default function MemoryForm({ initialValues, onSubmit, submitLabel, error }) {
  const [form, setForm] = useState({
    title: initialValues?.title || '',
    countryCode: initialValues?.countryCode || '',
    visitedAt: initialValues?.visitedAt || '',
    visitedAtEnd: initialValues?.visitedAtEnd || '',
    description: initialValues?.description || '',
    isPublic: initialValues?.isPublic ?? false,
    tripId: initialValues?.tripId ? String(initialValues.tripId) : '',
    startTime: initialValues?.startTime || ''
  })

  // ---- place ----
  // place: { latitude, longitude, city, countryCode, country } or null.
  // Coordinates are always rounded to 2 decimals before they're stored here.
  const [place, setPlace] = useState(() => initialPlace(initialValues))
  const [placeLookup, setPlaceLookup] = useState('idle') // 'idle' | 'looking' | 'failed'
  const [editingPlace, setEditingPlace] = useState(false)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState({ status: 'idle', results: [], error: null }) // 'idle' | 'searching' | 'done' | 'error'
  const placeRef = useRef(place)
  placeRef.current = place
  const lookupRef = useRef(0) // bumps to cancel an older photo-place lookup
  const placeRemovedRef = useRef(false) // after "Remove", photos don't set a place again
  const metaRef = useRef(new WeakMap()) // File -> { takenAt, location }
  const newFilesRef = useRef([])

  // existing URLs (populated in edit mode from saved memory)
  const [existingPhotos, setExistingPhotos] = useState(
    initialValues?.photos || []
  )
  // new local files selected by the user
  const [newFiles, setNewFiles] = useState([]) // [{ file: File, preview: string }]

  const [submitting, setSubmitting] = useState(false)
  const [uploadError, setUploadError] = useState(null)
  // Kept across attempts, so a retry doesn't resize or upload a photo again.
  const resizedRef = useRef(new WeakMap()) // File -> resized JPEG
  const uploadedRef = useRef(new WeakMap()) // File -> { filename, url }
  const fileInputRef = useRef(null)

  const [trips, setTrips] = useState([])
  const [tripSort, setTripSort] = useState('country')

  useEffect(() => {
    getTrips().then((res) => setTrips(res.data)).catch(() => {})
  }, [])

  const sortedTrips = useMemo(() => {
    const list = [...trips]
    if (tripSort === 'country' && form.countryCode) {
      list.sort((a, b) => {
        const aMatch = a.countryCodes?.includes(form.countryCode) ? 0 : 1
        const bMatch = b.countryCodes?.includes(form.countryCode) ? 0 : 1
        if (aMatch !== bMatch) return aMatch - bMatch
        return new Date(b.startDate) - new Date(a.startDate)
      })
    } else {
      list.sort((a, b) => new Date(b.startDate) - new Date(a.startDate))
    }
    return list
  }, [trips, tripSort, form.countryCode])

  useEffect(() => { newFilesRef.current = newFiles }, [newFiles])

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target
    setForm((prev) => ({ ...prev, [name]: type === 'checkbox' ? checked : value }))
    // A different country than the place's means the place no longer fits.
    if (name === 'countryCode' && placeRef.current?.countryCode && value !== placeRef.current.countryCode) {
      clearPlace()
    }
  }

  const clearPlace = () => {
    lookupRef.current++
    setPlace(null)
    setPlaceLookup('idle')
  }

  const handleFileSelect = (e) => {
    const files = Array.from(e.target.files)
    const entries = files.map(file => ({
      file,
      preview: URL.createObjectURL(file)
    }))
    const all = [...newFilesRef.current, ...entries]
    newFilesRef.current = all
    setNewFiles(all)
    e.target.value = ''
    // Read date and GPS from the originals (resizing for upload strips them).
    Promise.all(files.map(async (file) => metaRef.current.set(file, await readPhotoMetadata(file))))
      .then(() => fillFromPhotos())
  }

  // Fills in what the photos know, but only where the user hasn't: the date,
  // start time, place (the one most photos were taken at) and its country.
  const fillFromPhotos = () => {
    const metas = newFilesRef.current.map((f) => metaRef.current.get(f.file)).filter(Boolean)
    const moment = earliestPhotoMoment(metas, localToday())
    if (moment) {
      setForm((prev) => ({
        ...prev,
        visitedAt: prev.visitedAt || moment.date,
        // Only a time from the same day as the memory's date makes sense.
        startTime: prev.startTime || (!prev.visitedAt || prev.visitedAt === moment.date ? moment.time : '')
      }))
    }

    if (placeRef.current || placeRemovedRef.current) return
    const coords = mainPhotoPlace(metas)
    if (!coords) return
    const token = ++lookupRef.current
    const pending = placeFromReverse(coords, null) // coordinates now; the name follows
    placeRef.current = pending
    setPlace(pending)
    setPlaceLookup('looking')
    reversePlaces([coords])
      .then((res) => res.data.results[0])
      .catch(() => null)
      .then((result) => {
        if (token !== lookupRef.current) return // replaced, removed or picked since
        const found = placeFromReverse(coords, result)
        setPlace(found)
        setPlaceLookup(result ? 'idle' : 'failed')
        if (found.countryCode) setForm((prev) => (prev.countryCode ? prev : { ...prev, countryCode: found.countryCode }))
      })
  }

  // Search runs only on the button or Enter, never while typing:
  // Nominatim doesn't allow autocomplete.
  const runSearch = async () => {
    const q = query.trim()
    if (q.length < 2 || search.status === 'searching') return
    setSearch({ status: 'searching', results: [], error: null })
    try {
      const res = await searchPlaces(q)
      setSearch({ status: 'done', results: res.data.results, error: null })
    } catch (err) {
      setSearch({ status: 'error', results: [], error: err.response?.data?.error || "Couldn't search for places. Please try again." })
    }
  }

  const pickPlace = (result) => {
    const picked = placeFromSearch(result)
    lookupRef.current++
    placeRef.current = picked
    setPlace(picked)
    setPlaceLookup('idle')
    setEditingPlace(false)
    setSearch({ status: 'idle', results: [], error: null })
    setQuery('')
    // Picking a place sets the country too.
    if (picked.countryCode) setForm((prev) => ({ ...prev, countryCode: picked.countryCode }))
  }

  const removePlace = () => {
    placeRemovedRef.current = true
    clearPlace()
    setEditingPlace(false)
  }

  const removeExisting = (index) => {
    setExistingPhotos(prev => prev.filter((_, i) => i !== index))
  }

  const removeNew = (index) => {
    URL.revokeObjectURL(newFiles[index].preview)
    setNewFiles(prev => prev.filter((_, i) => i !== index))
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setSubmitting(true)
    setUploadError(null)
    try {
      let photos = [...existingPhotos]
      if (newFiles.length > 0) {
        const files = newFiles.map((f) => f.file)
        const todo = files.filter((f) => !uploadedRef.current.has(f))
        try {
          await uploadPhotos(todo, {
            resized: resizedRef.current,
            onUploaded: (i, result) => uploadedRef.current.set(todo[i], result)
          })
        } catch (err) {
          // Keep the form and picked photos as they are, and don't save the memory.
          setUploadError(err.message || "Couldn't upload your photos. Please try again.")
          return
        }
        // New photos are saved by filename; the server turns them into links.
        photos = [...photos, ...files.map((f) => uploadedRef.current.get(f).filename)]
      }
      const country = COUNTRY_LIST.find((c) => c.code === form.countryCode)?.name || ''
      // A place lookup still running or failed never blocks saving: the
      // rounded coordinates are saved, with the city if it's known.
      await onSubmit({
        ...form,
        country,
        photos,
        tripId: form.tripId || null,
        startTime: form.startTime || null,
        latitude: place ? place.latitude : null,
        longitude: place ? place.longitude : null,
        city: place ? place.city : null
      })
    } finally {
      setSubmitting(false)
    }
  }

  const totalPhotos = existingPhotos.length + newFiles.length

  return (
    <form className="memory-form" onSubmit={handleSubmit}>
      {error && <p className="error-text">{error}</p>}
      {uploadError && <p className="error-text">{uploadError}</p>}

      <div className="field">
        <label htmlFor="title">Title</label>
        <input
          id="title"
          name="title"
          value={form.title}
          onChange={handleChange}
          placeholder="A weekend in Lisbon"
          required
        />
      </div>

      <div className="memory-form-row">
        <div className="field">
          <label htmlFor="countryCode">Country</label>
          <select id="countryCode" name="countryCode" value={form.countryCode} onChange={handleChange} required>
            <option value="" disabled>Select a country…</option>
            {COUNTRY_LIST.map((c) => (
              <option key={c.code} value={c.code}>{c.name}</option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="visitedAt">Date Visited</label>
          <input
            id="visitedAt"
            name="visitedAt"
            type="date"
            value={form.visitedAt}
            max={TODAY}
            onChange={handleChange}
            required
          />
        </div>
      </div>

      <div className="memory-form-row">
        <div className="field">
          <label htmlFor="visitedAtEnd">End Date <span className="photo-count">(optional, for multi-day)</span></label>
          <input
            id="visitedAtEnd"
            name="visitedAtEnd"
            type="date"
            value={form.visitedAtEnd}
            min={form.visitedAt || undefined}
            onChange={handleChange}
          />
        </div>
        <div className="field">
          <label htmlFor="startTime">Start Time <span className="photo-count">(optional, orders same-day memories)</span></label>
          <input
            id="startTime"
            name="startTime"
            type="time"
            value={form.startTime}
            onChange={handleChange}
          />
        </div>
      </div>

      <section className="field memory-place" aria-labelledby="place-label">
        <span id="place-label" className="memory-place-label">Place</span>
        {place && !editingPlace ? (
          <div className="memory-place-current">
            <p className="memory-place-name">
              {place.countryCode && <span aria-hidden="true">{getFlagEmoji(place.countryCode)} </span>}
              {[place.city, place.country].filter(Boolean).join(', ') ||
                formatCoords({ lat: place.latitude, lon: place.longitude })}
              {placeLookup === 'looking' && <span className="memory-place-note"> · Finding place…</span>}
              {placeLookup === 'failed' && <span className="memory-place-note"> · Couldn't find the name, but the location will still be saved</span>}
            </p>
            {place.countryCode && form.countryCode && place.countryCode !== form.countryCode && (
              <p className="memory-place-mismatch">
                This place is in {place.country}, but the memory's country is {getCountryName(form.countryCode)}.
              </p>
            )}
            <div className="memory-place-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditingPlace(true)}>Change</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={removePlace}>Remove</button>
            </div>
          </div>
        ) : (
          <div className="memory-place-search">
            <p className="memory-place-hint">
              {place ? 'Search for a different place.' : 'Add a place so this memory shows on maps. Photos with location data fill this in for you.'}
            </p>
            <div className="memory-place-search-row">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault() // search, don't submit the form
                    runSearch()
                  }
                }}
                placeholder="e.g. Sintra, Portugal"
                aria-label="Search for a place"
              />
              <button type="button" className="btn btn-secondary" onClick={runSearch} disabled={query.trim().length < 2 || search.status === 'searching'}>
                {search.status === 'searching' ? 'Searching…' : 'Search'}
              </button>
              {place && (
                <button type="button" className="btn btn-secondary" onClick={() => { setEditingPlace(false); setSearch({ status: 'idle', results: [], error: null }) }}>
                  Cancel
                </button>
              )}
            </div>
            {search.status === 'error' && <p className="error-text">{search.error}</p>}
            {search.status === 'done' && search.results.length === 0 && (
              <p className="memory-place-hint">No places found. Try adding the country, e.g. "Sintra, Portugal".</p>
            )}
            {search.results.length > 0 && (
              <ul className="memory-place-results">
                {search.results.map((r, i) => (
                  <li key={`${r.lat},${r.lon},${i}`}>
                    <button type="button" onClick={() => pickPlace(r)}>{searchResultLabel(r)}</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <p className="memory-place-credit">
          Place names ©{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>
        </p>
      </section>

      <div className="field">
        <label htmlFor="tripId">Add to Trip</label>
        <div className="trip-sort-toggle">
          <button
            type="button"
            className={tripSort === 'country' ? 'active' : ''}
            onClick={() => setTripSort('country')}
          >
            Match country
          </button>
          <button
            type="button"
            className={tripSort === 'recent' ? 'active' : ''}
            onClick={() => setTripSort('recent')}
          >
            Most recent
          </button>
        </div>
        <select id="tripId" name="tripId" value={form.tripId} onChange={handleChange}>
          <option value="">None / Standalone</option>
          {sortedTrips.map((trip) => (
            <option key={trip.id} value={trip.id}>
              {trip.name} · {(trip.countryCodes || []).map(getCountryName).join(', ')} · {formatDate(trip.startDate, { year: 'numeric', month: 'short' })}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label htmlFor="description">Journal Entry</label>
        <textarea
          id="description"
          name="description"
          value={form.description}
          onChange={handleChange}
          placeholder="What made this trip memorable?"
        />
      </div>

      <div className="field">
        <label>Photos {totalPhotos > 0 && <span className="photo-count">({totalPhotos})</span>}</label>
        <div className="photo-picker">
          {existingPhotos.map((url, i) => (
            <div key={`ex-${i}`} className="photo-thumb">
              <img src={url} alt="" />
              <button type="button" className="photo-remove" onClick={() => removeExisting(i)}>×</button>
            </div>
          ))}
          {newFiles.map((entry, i) => (
            <div key={`new-${i}`} className="photo-thumb">
              <img src={entry.preview} alt="" />
              <button type="button" className="photo-remove" onClick={() => removeNew(i)}>×</button>
            </div>
          ))}
          <button
            type="button"
            className="photo-add-btn"
            onClick={() => fileInputRef.current?.click()}
          >
            <span className="photo-add-icon">+</span>
            <span>Add Photos</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={handleFileSelect}
            style={{ display: 'none' }}
          />
        </div>
      </div>

      <label className="memory-form-toggle">
        <input type="checkbox" name="isPublic" checked={form.isPublic} onChange={handleChange} />
        Make this memory public
      </label>

      <button type="submit" className="btn btn-primary memory-form-submit" disabled={submitting}>
        {submitting ? 'Saving…' : submitLabel}
      </button>
    </form>
  )
}
