import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import useAuthStore from '../store/authStore'
import { getMe } from '../api/auth'
import { getMemories } from '../api/memories'
import { getVisitedCountries } from '../api/map'
import { getTrips } from '../api/trips'
import MemoryCard from '../components/MemoryCard'
import TripCard from '../components/TripCard'
import { formatDate } from '../utils/dates'
import { groupTrips } from '../utils/tripGroups'
import './Dashboard.css'

// A dashboard section: heading, "View all" link, then the cards, or a short
// friendly line when there's nothing to show.
function DashboardSection({ id, title, viewAll, loading, loadingText, empty, children }) {
  return (
    <section className="dashboard-recent" aria-labelledby={id}>
      <div className="dashboard-recent-header">
        <h2 id={id}>{title}</h2>
        <Link to={viewAll} aria-label={`View all: ${title}`}>View all →</Link>
      </div>
      {loading ? <p className="dashboard-empty">{loadingText}</p> : (children || <p className="dashboard-empty">{empty}</p>)}
    </section>
  )
}

export default function Dashboard() {
  const user = useAuthStore((state) => state.user)
  const token = useAuthStore((state) => state.token)
  const setAuth = useAuthStore((state) => state.setAuth)
  const [memories, setMemories] = useState([])
  const [trips, setTrips] = useState([])
  const [countriesVisited, setCountriesVisited] = useState(0)
  const [loading, setLoading] = useState(true)

  // user info isn't persisted across reloads, only the token is - refetch it if missing
  useEffect(() => {
    if (!user && token) {
      getMe().then((res) => setAuth(res.data, token)).catch(() => {})
    }
  }, [user, token, setAuth])

  useEffect(() => {
    const load = async () => {
      try {
        const [memoriesRes, countriesRes, tripsRes] = await Promise.all([getMemories(), getVisitedCountries(), getTrips()])
        setMemories(memoriesRes.data)
        setCountriesVisited(countriesRes.data.length)
        setTrips(tripsRes.data) // newest first
      } catch (err) {
        console.error('Failed to load dashboard data', err)
      } finally {
        setLoading(false)
      }
    }
    load()
  }, [])

  // Same split as My Trips: happening now first, then ended trips (newest
  // first); upcoming trips only in their own section.
  const groups = groupTrips(trips)
  const startedCount = groups.current.length + groups.past.length
  const recentTrips = [...groups.current, ...groups.past].slice(0, 3)
  const upcomingTrips = groups.upcoming.slice(0, 3)
  const recentMemories = memories.slice(0, 4)
  const mostRecent = memories[0]
  const displayName = user?.displayName || user?.username || 'traveler'

  return (
    <div className="page dashboard-page">
      <header className="dashboard-header">
        <h1>Welcome back, {displayName}</h1>
        <p className="dashboard-subtitle">Here's a look at your journey so far.</p>
      </header>

      <div className="dashboard-stats">
        <div className="card stat-card">
          <span className="stat-value">{memories.length}</span>
          <span className="stat-label">Memories Logged</span>
        </div>
        <div className="card stat-card">
          <span className="stat-value">{startedCount}</span>
          <span className="stat-label">Trips</span>
          {groups.upcoming.length > 0 && (
            <span className="stat-note">+{groups.upcoming.length} planned</span>
          )}
        </div>
        <div className="card stat-card">
          <span className="stat-value">{countriesVisited}</span>
          <span className="stat-label">Countries Visited</span>
        </div>
        <div className="card stat-card">
          <span className="stat-value stat-value-sm">{mostRecent ? mostRecent.title : '—'}</span>
          <span className="stat-label">
            {mostRecent
              ? `Most Recent · ${mostRecent.country} · ${formatDate(mostRecent.visitedAt)}`
              : 'Most Recent Trip'}
          </span>
        </div>
      </div>

      <div className="dashboard-actions">
        <Link to="/memories/create" className="btn btn-primary">+ Add Memory</Link>
        <Link to="/trips/new" className="btn btn-navy">+ Add Trip</Link>
        <Link to="/map" className="btn btn-secondary">View Map</Link>
        <Link to="/memories" className="btn btn-secondary">View All Memories</Link>
        <Link to="/explore" className="btn btn-secondary">✈ Explore Trips</Link>
      </div>

      <DashboardSection id="dash-recent-trips" title="Recent Trips" viewAll="/trips" loading={loading} loadingText="Loading your trips…"
        empty={<>No trips yet. <Link to="/trips/new">Add a trip →</Link></>}>
        {recentTrips.length > 0 && (
          <div className="memory-grid">
            {recentTrips.map((trip) => <TripCard key={trip.id} trip={trip} />)}
          </div>
        )}
      </DashboardSection>

      <DashboardSection id="dash-recent-memories" title="Recent Memories" viewAll="/memories" loading={loading} loadingText="Loading your memories…"
        empty={<>No memories yet. <Link to="/memories/create">Add a memory →</Link></>}>
        {recentMemories.length > 0 && (
          <div className="memory-grid dashboard-memory-grid">
            {recentMemories.map((memory) => <MemoryCard key={memory.id} memory={memory} />)}
          </div>
        )}
      </DashboardSection>

      <DashboardSection id="dash-upcoming-trips" title="Upcoming Trips" viewAll="/trips" loading={loading} loadingText="Loading your trips…"
        empty={<>Nothing planned yet. <Link to="/explore">Plan a trip in Explore →</Link></>}>
        {upcomingTrips.length > 0 && (
          <div className="memory-grid">
            {upcomingTrips.map((trip) => <TripCard key={trip.id} trip={trip} />)}
          </div>
        )}
      </DashboardSection>
    </div>
  )
}
