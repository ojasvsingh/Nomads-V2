import { useState, useEffect } from 'react'
import { useParams, useNavigate, Link } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { getTrip, updateTrip, deleteTrip } from '../api/trips'
import { uploadPhotos } from '../utils/photoUpload'
import { getFlagEmoji, getCountryName } from '../utils/countries'
import { formatDate as formatUTCDate, isUpcoming } from '../utils/dates'
import MemoryCard from '../components/MemoryCard'
import CountryMultiSelect from '../components/CountryMultiSelect'
import ChoiceDialog from '../components/ChoiceDialog'
// Small; it fetches the map library itself only when the Map tab is opened.
import TripMap from '../components/TripMap'
import TripReplay from '../components/TripReplay'
import ShareTripDialog from '../components/ShareTripDialog'
import { buildRoute } from '../utils/tripRoute'
import './Trip.css'

const PLAN_NOTES_MAX = 8000 // the server's limit

// Links in plan notes open in a new tab.
// eslint-disable-next-line no-unused-vars
const MarkdownLink = ({ node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />

function formatDate(date) {
  return formatUTCDate(date, { year: 'numeric', month: 'long', day: 'numeric' })
}

export default function Trip() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [trip, setTrip] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState(null)
  const [saving, setSaving] = useState(false)
  const [tab, setTab] = useState('memories')
  // Asking whether to make the trip's private memories public too.
  const [askPublic, setAskPublic] = useState(false)
  const [replayOpen, setReplayOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)

  const fetchTrip = async () => {
    try {
      const res = await getTrip(id)
      setTrip(res.data)
    } catch (err) {
      setError('Failed to load this trip')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchTrip()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const startEditing = () => {
    setForm({
      name: trip.name,
      countryCodes: trip.countryCodes || [],
      startDate: trip.startDate.split('T')[0],
      endDate: trip.endDate.split('T')[0],
      coverPhoto: trip.coverPhoto || '',
      isPublic: Boolean(trip.isPublic),
      planNotes: trip.planNotes || ''
    })
    setEditing(true)
  }

  const handleChange = (e) => {
    const { name, value } = e.target
    setForm((prev) => ({ ...prev, [name]: value }))
  }

  const handleCoverPhotoSelect = async (e) => {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    setError(null)
    try {
      const [uploaded] = await uploadPhotos([file])
      // The viewing link shows it now; the server stores just the filename.
      setForm((prev) => ({ ...prev, coverPhoto: uploaded.url }))
    } catch (err) {
      setError(err.message || "Couldn't upload the cover photo. Please try again.")
    }
  }

  const privateMemoryCount = (trip?.memories || []).filter((m) => !m.isPublic).length

  const handleSave = async (e) => {
    e.preventDefault()
    setError(null)
    if (form.countryCodes.length === 0) {
      setError('Select at least one country')
      return
    }
    // Private -> public with private memories: ask about the memories first.
    if (!trip.isPublic && form.isPublic && privateMemoryCount > 0) {
      setAskPublic(true)
      return
    }
    await saveTrip(false)
  }

  // Making a trip private never changes its memories.
  const saveTrip = async (makeMemoriesPublic) => {
    if (saving) return
    setAskPublic(false)
    setSaving(true)
    try {
      const res = await updateTrip(id, { ...form, makeMemoriesPublic })
      if (res.data.memoriesMadePublic > 0) {
        await fetchTrip() // reload so the memories show their new setting
      } else {
        setTrip((prev) => ({ ...prev, ...res.data }))
      }
      setEditing(false)
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to update trip')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!window.confirm('Delete this trip? Memories in it will become standalone, not deleted.')) return
    try {
      await deleteTrip(id)
      navigate('/trips')
    } catch (err) {
      setError('Failed to delete this trip')
    }
  }

  if (loading) {
    return (
      <div className="page trip-page">
        <p>Loading trip…</p>
      </div>
    )
  }

  if (error && !trip) {
    return (
      <div className="page trip-page">
        <Link to="/trips" className="memory-back">← Back to My Trips</Link>
        <p className="error-text">{error}</p>
      </div>
    )
  }

  const memories = trip.memories || []
  // The replay needs at least one memory with a place.
  const canReplay = buildRoute(memories).stops.length > 0
  const media = memories.flatMap((m) => (m.photos || []).map((url) => ({ url, memoryId: m.id, title: m.title })))

  return (
    <div className="page trip-page">
      <Link to="/trips" className="memory-back">← Back to My Trips</Link>

      <div className="card trip-detail">
        {trip.coverPhoto && !editing && (
          <div className="trip-cover">
            <img src={trip.coverPhoto} alt={trip.name} />
          </div>
        )}

        {!editing ? (
          <header className="trip-detail-header">
            <div className="trip-detail-title-group">
              <h1>{trip.name}</h1>
              <p className="trip-detail-meta">
                {(trip.countryCodes || []).map((code) => (
                  <span key={code} className="trip-detail-country">
                    {getFlagEmoji(code)} {getCountryName(code)}
                  </span>
                ))} ·{' '}
                {formatDate(trip.startDate)} – {formatDate(trip.endDate)}
              </p>
              {isUpcoming(trip) && <span className="private-badge upcoming-badge trip-detail-private">Upcoming</span>}
              {!trip.isPublic && <span className="private-badge trip-detail-private">Private</span>}
              {trip.isPublic && trip.shareToken && <span className="private-badge trip-detail-shared">Link on</span>}
            </div>
            <div className="trip-detail-actions">
              {canReplay && (
                <button className="btn btn-primary" onClick={() => setReplayOpen(true)}>▶ Play Trip</button>
              )}
              <button className="btn btn-navy" onClick={() => setShareOpen(true)}>Share</button>
              <button className="btn btn-secondary" onClick={startEditing}>Edit</button>
              <button className="btn btn-danger" onClick={handleDelete}>Delete</button>
            </div>
          </header>
        ) : (
          <form className="memory-form trip-edit-form" onSubmit={handleSave}>
            <div className="field">
              <label htmlFor="name">Trip Name</label>
              <input id="name" name="name" value={form.name} onChange={handleChange} required />
            </div>

            <div className="field">
              <label>Countries</label>
              <CountryMultiSelect
                value={form.countryCodes}
                onChange={(countryCodes) => setForm((prev) => ({ ...prev, countryCodes }))}
              />
            </div>

            <div className="memory-form-row">
              <div className="field">
                <label htmlFor="startDate">Start Date</label>
                <input id="startDate" name="startDate" type="date" value={form.startDate} onChange={handleChange} required />
              </div>
              <div className="field">
                <label htmlFor="endDate">End Date</label>
                <input id="endDate" name="endDate" type="date" value={form.endDate} min={form.startDate} onChange={handleChange} required />
              </div>
            </div>

            <div className="field">
              <label>Cover Photo</label>
              {form.coverPhoto && (
                <div className="photo-thumb trip-cover-thumb">
                  <img src={form.coverPhoto} alt="" />
                  <button type="button" className="photo-remove" onClick={() => setForm((p) => ({ ...p, coverPhoto: '' }))}>×</button>
                </div>
              )}
              <input type="file" accept="image/*" onChange={handleCoverPhotoSelect} />
            </div>

            <div className="field">
              <label htmlFor="planNotes">Plan <span className="photo-count">(optional, markdown)</span></label>
              <textarea
                id="planNotes"
                name="planNotes"
                className="trip-plan-input"
                value={form.planNotes}
                onChange={handleChange}
                rows={14}
                maxLength={PLAN_NOTES_MAX}
                placeholder={'## Day 1\n- Arrive, check in\n- Evening walk'}
              />
              <p className="trip-plan-count">{form.planNotes.length} / {PLAN_NOTES_MAX}</p>
            </div>

            <label className="memory-form-toggle">
              <input
                type="checkbox"
                checked={form.isPublic}
                onChange={(e) => setForm((prev) => ({ ...prev, isPublic: e.target.checked }))}
              />
              Make this trip public
            </label>

            {error && <p className="error-text">{error}</p>}

            <div className="trip-edit-actions">
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Trip'}</button>
              <button type="button" className="btn btn-secondary" onClick={() => setEditing(false)}>Cancel</button>
            </div>
          </form>
        )}

        {!editing && trip.planNotes && (
          <details className="trip-plan" open>
            <summary>Plan</summary>
            <div className="trip-plan-body">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: MarkdownLink }}>{trip.planNotes}</ReactMarkdown>
            </div>
          </details>
        )}

        {!editing && (
          <>
            <div className="trip-tabs">
              <button className={tab === 'memories' ? 'active' : ''} onClick={() => setTab('memories')}>
                Memories ({memories.length})
              </button>
              <button className={tab === 'media' ? 'active' : ''} onClick={() => setTab('media')}>
                Media ({media.length})
              </button>
              <button className={tab === 'map' ? 'active' : ''} onClick={() => setTab('map')}>
                Map
              </button>
              <Link
                to="/memories/create"
                state={{ tripId: trip.id, countryCode: trip.countryCodes?.[0] }}
                className="btn btn-secondary trip-add-memory"
              >
                + Add Memory
              </Link>
            </div>

            {tab === 'memories' && (
              memories.length > 0 ? (
                <div className="memory-grid">
                  {memories.map((memory) => (
                    <MemoryCard key={memory.id} memory={memory} />
                  ))}
                </div>
              ) : (
                <p className="trip-empty">No memories logged for this trip yet.</p>
              )
            )}

            {tab === 'map' && <TripMap memories={memories} />}

            {tab === 'media' && (
              media.length > 0 ? (
                <div className="trip-media-grid">
                  {media.map((item, i) => (
                    <img
                      key={i}
                      src={item.url}
                      alt={item.title}
                      onClick={() => navigate(`/memories/${item.memoryId}`)}
                    />
                  ))}
                </div>
              ) : (
                <p className="trip-empty">No photos yet — add some to this trip's memories.</p>
              )
            )}
          </>
        )}
      </div>

      {replayOpen && <TripReplay trip={trip} onClose={() => setReplayOpen(false)} />}
      {shareOpen && <ShareTripDialog trip={trip} onChanged={fetchTrip} onClose={() => setShareOpen(false)} />}

      {askPublic && (
        <ChoiceDialog
          title="Make memories public too?"
          message={`This trip has ${privateMemoryCount} private ${privateMemoryCount === 1 ? 'memory' : 'memories'}. Do you want to make ${privateMemoryCount === 1 ? 'it' : 'them'} public as well?`}
          choices={[
            { value: 'all', label: 'Make all public', variant: 'primary' },
            { value: 'trip', label: 'Only the trip' }
          ]}
          onChoose={(choice) => saveTrip(choice === 'all')}
          onCancel={() => setAskPublic(false)}
        />
      )}
    </div>
  )
}
