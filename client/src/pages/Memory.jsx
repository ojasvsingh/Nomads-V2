import { useState, useEffect } from 'react'
import { useParams, useNavigate, Link } from 'react-router-dom'
import { getMemory, deleteMemory } from '../api/memories'
import { getFlagEmoji } from '../utils/countries'
import { formatDate } from '../utils/dates'
import Lightbox from '../components/Lightbox'
import './Memory.css'

export default function Memory() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [memory, setMemory] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [lightboxIndex, setLightboxIndex] = useState(null)

  useEffect(() => {
    const fetchMemory = async () => {
      setLoading(true)
      try {
        const res = await getMemory(id)
        setMemory(res.data)
      } catch (err) {
        setError('Failed to load this memory')
      } finally {
        setLoading(false)
      }
    }
    fetchMemory()
  }, [id])

  const handleDelete = async () => {
    if (!window.confirm('Delete this memory? This cannot be undone.')) return
    try {
      await deleteMemory(id)
      navigate('/memories')
    } catch (err) {
      setError('Failed to delete this memory')
    }
  }

  if (loading) {
    return (
      <div className="page memory-page">
        <p>Loading memory…</p>
      </div>
    )
  }

  if (error || !memory) {
    return (
      <div className="page memory-page">
        <Link to="/memories" className="memory-back">← Back to Memories</Link>
        <p className="error-text">{error || 'Memory not found'}</p>
      </div>
    )
  }

  // Memories in a trip go back to that trip.
  const back = memory.tripId
    ? { to: `/trips/${memory.tripId}`, label: `← Back to ${memory.trip?.name || 'Trip'}` }
    : { to: '/memories', label: '← Back to Memories' }

  return (
    <div className="page memory-page">
      <Link to={back.to} className="memory-back">{back.label}</Link>

      <div className="card memory-detail">
        <header className="memory-detail-header">
          <div className="memory-detail-title-group">
            <h1>{memory.title}</h1>
            <p className="memory-detail-meta">
              {getFlagEmoji(memory.countryCode)} {memory.country} ·{' '}
              {formatDate(memory.visitedAt, {
                year: 'numeric',
                month: 'long',
                day: 'numeric'
              })}
              {memory.visitedAtEnd && ` – ${formatDate(memory.visitedAtEnd, {
                year: 'numeric',
                month: 'long',
                day: 'numeric'
              })}`}
            </p>
            {(memory.tripId || !memory.isPublic) && (
              <div className="memory-detail-tags">
                {memory.tripId && (
                  <Link to={`/trips/${memory.tripId}`} className="memory-trip-link">
                    Part of trip: {memory.trip?.name || 'View trip'} →
                  </Link>
                )}
                {!memory.isPublic && <span className="private-badge">Private</span>}
              </div>
            )}
          </div>
          <div className="memory-detail-actions">
            <Link to={`/memories/${memory.id}/edit`} className="btn btn-secondary">Edit</Link>
            <button className="btn btn-danger" onClick={handleDelete}>Delete</button>
          </div>
        </header>

        {memory.photos?.length > 0 && (
          <div className="memory-gallery">
            {memory.photos.map((url, i) => (
              <button
                key={i}
                type="button"
                className="memory-gallery-item"
                onClick={() => setLightboxIndex(i)}
                aria-label={`Open ${memory.title} photo ${i + 1}`}
              >
                <img src={url} alt={`${memory.title} photo ${i + 1}`} />
              </button>
            ))}
          </div>
        )}

        {lightboxIndex !== null && (
          <Lightbox
            photos={memory.photos}
            startIndex={lightboxIndex}
            alt={memory.title}
            onClose={() => setLightboxIndex(null)}
          />
        )}

        {memory.description && (
          <div className="memory-description">
            <p>{memory.description}</p>
          </div>
        )}
      </div>
    </div>
  )
}
