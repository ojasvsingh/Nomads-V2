import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { getSharedTrip } from '../api/share'
import { getFlagEmoji, getCountryName } from '../utils/countries'
import { formatDate } from '../utils/dates'
import { buildRoute } from '../utils/tripRoute'
import TripMap from '../components/TripMap'
import TripReplay from '../components/TripReplay'
import Lightbox from '../components/Lightbox'
import './Trip.css'
import './SharedTrip.css'

const longDate = (d) => formatDate(d, { year: 'numeric', month: 'long', day: 'numeric' })

// A trip shared by link. Public: works logged in or out, read-only.
export default function SharedTrip() {
  const { token } = useParams()
  const [state, setState] = useState({ status: 'loading' }) // loading | ready | notfound | error
  const [tab, setTab] = useState('memories')
  const [replayOpen, setReplayOpen] = useState(false)
  const [viewer, setViewer] = useState(null) // { memoryIndex, photoIndex }

  // Shared links aren't meant for search engines.
  useEffect(() => {
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex'
    document.head.appendChild(meta)
    const previousTitle = document.title
    return () => {
      meta.remove()
      document.title = previousTitle
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading' })
    getSharedTrip(token)
      .then((res) => {
        if (cancelled) return
        setState({ status: 'ready', trip: res.data })
        document.title = `${res.data.name} · Nomads`
      })
      .catch((err) => {
        if (cancelled) return
        if (err.response?.status === 404) setState({ status: 'notfound' })
        else setState({ status: 'error', message: err.response?.data?.error || "Couldn't load this trip. Check your connection and try again." })
      })
    return () => { cancelled = true }
  }, [token])

  if (state.status === 'loading') {
    return <div className="page trip-page"><p>Loading trip…</p></div>
  }

  if (state.status === 'notfound' || state.status === 'error') {
    return (
      <div className="page trip-page shared-trip-page">
        <div className="card shared-trip-missing">
          <h1>{state.status === 'notfound' ? "This trip isn't available" : 'Something went wrong'}</h1>
          <p>
            {state.status === 'notfound'
              ? 'The link may have been turned off, or the trip may no longer be shared. If someone sent you this link, ask them for a new one.'
              : state.message}
          </p>
        </div>
        <MadeWithNomads />
      </div>
    )
  }

  const { trip } = state
  const memories = trip.memories
  const canReplay = buildRoute(memories).stops.length > 0
  const viewerMemory = viewer ? memories[viewer.memoryIndex] : null

  return (
    <div className="page trip-page shared-trip-page">
      <div className="card trip-detail">
        {trip.coverPhoto && (
          <div className="trip-cover">
            <img src={trip.coverPhoto} alt={trip.name} />
          </div>
        )}

        <header className="trip-detail-header">
          <div className="trip-detail-title-group">
            <h1>{trip.name}</h1>
            <p className="trip-detail-meta">
              {(trip.countryCodes || []).map((code) => (
                <span key={code} className="trip-detail-country">
                  {getFlagEmoji(code)} {getCountryName(code)}
                </span>
              ))} ·{' '}
              {longDate(trip.startDate)} – {longDate(trip.endDate)}
            </p>
            <p className="shared-trip-by">Shared by {trip.sharedBy}</p>
          </div>
          {canReplay && (
            <div className="trip-detail-actions">
              <button className="btn btn-primary" onClick={() => setReplayOpen(true)}>▶ Play Trip</button>
            </div>
          )}
        </header>

        <div className="trip-tabs">
          <button className={tab === 'memories' ? 'active' : ''} onClick={() => setTab('memories')}>
            Memories ({memories.length})
          </button>
          <button className={tab === 'map' ? 'active' : ''} onClick={() => setTab('map')}>
            Map
          </button>
        </div>

        {tab === 'map' && <TripMap memories={memories} linkMemories={false} />}

        {tab === 'memories' && (
          memories.length === 0 ? (
            <p className="trip-empty">There are no memories to show for this trip yet.</p>
          ) : (
            <ol className="shared-memories">
              {memories.map((m, memoryIndex) => (
                <li key={m.id} className="shared-memory">
                  <h2>{m.title}</h2>
                  <p className="shared-memory-meta">
                    {m.countryCode && <span aria-hidden="true">{getFlagEmoji(m.countryCode)} </span>}
                    {[m.city, m.country].filter(Boolean).join(', ')}
                    {' · '}
                    {longDate(m.visitedAt)}
                    {m.visitedAtEnd && ` – ${longDate(m.visitedAtEnd)}`}
                    {m.startTime && ` · ${m.startTime}`}
                  </p>
                  {m.description && <p className="shared-memory-journal">{m.description}</p>}
                  {m.photos.length > 0 && (
                    <div className="shared-memory-photos">
                      {m.photos.map((url, photoIndex) => (
                        <button
                          key={url}
                          type="button"
                          className="shared-memory-photo"
                          onClick={() => setViewer({ memoryIndex, photoIndex })}
                          aria-label={`View ${m.title} photo ${photoIndex + 1}`}
                        >
                          <img src={url} alt={`${m.title} photo ${photoIndex + 1}`} loading="lazy" />
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )
        )}
      </div>

      <MadeWithNomads />

      {viewerMemory && (
        <Lightbox
          key={`${viewer.memoryIndex}-${viewer.photoIndex}`}
          photos={viewerMemory.photos}
          startIndex={viewer.photoIndex}
          alt={viewerMemory.title}
          onClose={() => setViewer(null)}
        />
      )}
      {replayOpen && <TripReplay trip={trip} onClose={() => setReplayOpen(false)} />}
    </div>
  )
}

function MadeWithNomads() {
  return (
    <footer className="shared-trip-footer">
      Made with <Link to="/register">Nomads</Link>, a travel scrapbook. <Link to="/register">Start your own →</Link>
    </footer>
  )
}
