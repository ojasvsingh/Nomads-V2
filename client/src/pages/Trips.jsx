import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { getTrips } from '../api/trips'
import TripCard from '../components/TripCard'
import { tripPhase } from '../utils/dates'
import './Trips.css'

const day = (value) => String(value || '').slice(0, 10)
const byStart = (a, b) => day(a.startDate).localeCompare(day(b.startDate)) || a.id - b.id
// Most recently ended first; then the later start, then the newer trip.
const byNewest = (a, b) =>
  day(b.endDate).localeCompare(day(a.endDate)) || day(b.startDate).localeCompare(day(a.startDate)) || b.id - a.id

// Splits trips into happening now, upcoming (soonest first) and past (newest first).
function groupTrips(trips, now = new Date()) {
  const groups = { current: [], upcoming: [], past: [] }
  for (const trip of trips) groups[tripPhase(trip, now)].push(trip)
  groups.current.sort(byStart)
  groups.upcoming.sort(byStart)
  groups.past.sort(byNewest)
  return groups
}

// "1 happening now · 2 upcoming · 3 past", leaving out empty groups.
function summary(groups) {
  const parts = [
    [groups.current.length, 'happening now'],
    [groups.upcoming.length, 'upcoming'],
    [groups.past.length, 'past'],
  ].filter(([n]) => n > 0)
  return parts.map(([n, label]) => `${n} ${label}`).join(' · ')
}

function TripSection({ id, title, trips, children }) {
  return (
    <section className="trips-section" aria-labelledby={id}>
      <div className="trips-section-header">
        <h2 id={id}>{title}</h2>
        <span className="trips-section-count">{trips.length}</span>
      </div>
      {trips.length > 0 ? (
        <div className="memory-grid">
          {trips.map((trip) => <TripCard key={trip.id} trip={trip} />)}
        </div>
      ) : children}
    </section>
  )
}

export default function Trips() {
  const [trips, setTrips] = useState([])
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const fetchTrips = async () => {
      try {
        const res = await getTrips()
        setTrips(res.data)
      } catch (err) {
        setError('Failed to load trips')
      } finally {
        setLoading(false)
      }
    }
    fetchTrips()
  }, [])

  const groups = groupTrips(trips)

  return (
    <div className="page trips-page">
      <header className="trips-header">
        <div>
          <h1>My Trips</h1>
          {!loading && trips.length > 0 && <p className="trips-subtitle">{summary(groups)}</p>}
        </div>
        <Link to="/trips/new" className="btn btn-primary">+ New Trip</Link>
      </header>

      {error && <p className="error-text">{error}</p>}

      {loading && <p>Loading your trips…</p>}

      {!loading && !error && trips.length === 0 && (
        <div className="card empty-state">
          <p>You haven't created any trips yet. Group your memories by trip to see them together.</p>
          <Link to="/trips/new" className="btn btn-primary">Create your first trip</Link>
        </div>
      )}

      {trips.length > 0 && (
        <>
          {groups.current.length > 0 && (
            <TripSection id="trips-current" title="Happening now" trips={groups.current} />
          )}
          <TripSection id="trips-upcoming" title="Upcoming" trips={groups.upcoming}>
            <p className="trips-section-empty">
              Nothing planned yet. <Link to="/explore">Plan your next trip in Explore →</Link>
            </p>
          </TripSection>
          {groups.past.length > 0 && (
            <TripSection id="trips-past" title="Past trips" trips={groups.past} />
          )}
        </>
      )}
    </div>
  )
}
