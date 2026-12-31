import { useNavigate } from 'react-router-dom'
import { getFlagEmoji, getCountryName } from '../utils/countries'
import { formatDate, tripPhase } from '../utils/dates'
import './TripCard.css'

function formatRange(startDate, endDate) {
  const startStr = formatDate(startDate, { month: 'short', day: 'numeric' })
  const endStr = formatDate(endDate, { month: 'short', day: 'numeric', year: 'numeric' })
  return `${startStr} – ${endStr}`
}

export default function TripCard({ trip }) {
  const navigate = useNavigate()
  const memoryCount = trip._count?.memories ?? 0
  const countryCodes = trip.countryCodes || []
  const flags = countryCodes.map((code) => getFlagEmoji(code)).join(' ')
  const names = countryCodes.map((code) => getCountryName(code)).join(', ')
  const phase = tripPhase(trip)

  return (
    <div className="trip-card" onClick={() => navigate(`/trips/${trip.id}`)}>
      <div className="trip-card-photo">
        {trip.coverPhoto ? (
          <img src={trip.coverPhoto} alt={trip.name} />
        ) : (
          <div className="trip-card-placeholder">
            <span>{flags || '🌍'}</span>
          </div>
        )}
      </div>
      <div className="trip-card-caption">
        <h3>{trip.name}</h3>
        {phase === 'upcoming' && <span className="private-badge upcoming-badge trip-card-private">Upcoming</span>}
        {phase === 'current' && <span className="private-badge now-badge trip-card-private">Happening now</span>}
        {!trip.isPublic && <span className="private-badge trip-card-private">Private</span>}
        <p className="trip-card-meta">
          {flags} {names}
        </p>
        <p className="trip-card-date">{formatRange(trip.startDate, trip.endDate)}</p>
        <p className="trip-card-count">{memoryCount} {memoryCount === 1 ? 'memory' : 'memories'}</p>
      </div>
    </div>
  )
}
