import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { buildRoute, routeGeoJSON, routeBounds } from '../utils/tripRoute'
import { formatDate } from '../utils/dates'
import { loadMaplibre, MAP_STYLE_URL } from '../utils/loadMaplibre'
import './TripMap.css'

const ROUTE_COLOR = '#c2664a' // --terracotta
const ROUTE_CASING = '#fdf8ee' // --paper

const shortDate = (d) => formatDate(d, { month: 'short', day: 'numeric', year: 'numeric' })
const dateRange = (stop) => {
  if (!stop.startDate) return ''
  const a = shortDate(stop.startDate)
  const b = shortDate(stop.endDate)
  return a === b ? a : `${a} – ${b}`
}

// memories: the trip's memories in their existing order.
// linkMemories: false on pages for other people (the shared trip page), where
// the owner's memory and edit pages can't be opened.
export default function TripMap({ memories, linkMemories = true }) {
  const route = useMemo(() => buildRoute(memories), [memories])
  const hasMap = route.stops.length > 0

  return (
    <div className="trip-map">
      {hasMap ? (
        <MapView route={route} linkMemories={linkMemories} />
      ) : (
        <div className="trip-map-empty">
          <p className="trip-map-empty-title">No places to show yet</p>
          <p>
            None of this trip's memories have a location. Trips imported from photos with GPS will show
            their route here.
          </p>
        </div>
      )}

      {hasMap && route.unlocated.length > 0 && (
        <section className="trip-map-unlocated" aria-labelledby="trip-map-unlocated-title">
          <h3 id="trip-map-unlocated-title">Not on the map</h3>
          <ul>
            {route.unlocated.map((m) => (
              <li key={m.id}>
                {linkMemories ? <Link to={`/memories/${m.id}`}>{m.title}</Link> : <span>{m.title}</span>}
                {m.visitedAt && <span> · {shortDate(m.visitedAt)}</span>}
                {linkMemories && (
                  <>
                    {' · '}
                    <Link to={`/memories/${m.id}/edit`} className="trip-map-add-place" aria-label={`Add a place to ${m.title}`}>
                      Add a place
                    </Link>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function MapView({ route, linkMemories }) {
  const containerRef = useRef(null)
  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const [status, setStatus] = useState('loading') // 'loading' | 'ready' | 'error'

  useEffect(() => {
    let cancelled = false
    let map = null
    const markers = []
    setStatus('loading')

    loadMaplibre().then((maplibregl) => {
      if (cancelled || !containerRef.current) return
      const geojson = routeGeoJSON(route)
      const bounds = routeBounds(route, geojson)

      try {
        map = new maplibregl.Map({
          container: containerRef.current,
          style: MAP_STYLE_URL,
          bounds,
          fitBoundsOptions: { padding: 48, maxZoom: 11 },
          // One finger scrolls the page on phones; two fingers move the map.
          cooperativeGestures: true,
          attributionControl: { compact: true }
        })
      } catch {
        setStatus('error') // e.g. WebGL not available
        return
      }
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')

      let loaded = false
      map.on('error', () => {
        // Only a failure before the map is ready means it can't be shown;
        // a single tile failing later is not worth a message.
        if (!loaded && !cancelled) setStatus('error')
      })

      map.on('load', () => {
        if (cancelled) return
        loaded = true
        map.addSource('trip-route', { type: 'geojson', data: geojson })
        map.addLayer({
          id: 'trip-route-casing',
          type: 'line',
          source: 'trip-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': ROUTE_CASING, 'line-width': 6, 'line-opacity': 0.9 }
        })
        map.addLayer({
          id: 'trip-route-line',
          type: 'line',
          source: 'trip-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': ROUTE_COLOR, 'line-width': 3 }
        })
        setStatus('ready')
      })

      for (const pin of route.pins) {
        const el = document.createElement('button')
        el.type = 'button'
        el.className = 'trip-map-pin'
        el.textContent = pin.numbers.join(', ')
        el.setAttribute('aria-label', `Stop ${pin.numbers.join(' and ')}: ${pin.stops[0].label}`)

        const popup = new maplibregl.Popup({ offset: 18, maxWidth: '260px', focusAfterOpen: true })
          .setDOMContent(popupContent(pin, linkMemories ? (to) => navigateRef.current(to) : null))
        markers.push(new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([pin.lon, pin.lat])
          .setPopup(popup)
          .addTo(map))
      }
    }).catch(() => {
      if (!cancelled) setStatus('error')
    })

    return () => {
      cancelled = true
      markers.forEach((m) => m.remove())
      map?.remove()
    }
  }, [route])

  return (
    <div className="trip-map-frame">
      <div ref={containerRef} className="trip-map-canvas" />
      {status === 'loading' && <p className="trip-map-status" role="status">Loading map…</p>}
      {status === 'error' && (
        <div className="trip-map-status trip-map-error" role="alert">
          <p>The map couldn't load. Check your connection, or try another browser if this keeps happening.</p>
        </div>
      )}
    </div>
  )
}

// Popup for a pin: one section per visit, with links to its memories.
// Built with DOM nodes and textContent, so titles are never parsed as HTML.
function popupContent(pin, go) {
  const root = document.createElement('div')
  root.className = 'trip-map-popup'
  for (const stop of pin.stops) {
    const section = document.createElement('section')
    const h = document.createElement('h4')
    h.textContent = stop.label
    const meta = document.createElement('p')
    meta.className = 'trip-map-popup-meta'
    meta.textContent = `Stop ${stop.number}${dateRange(stop) ? ` · ${dateRange(stop)}` : ''}`
    const list = document.createElement('ul')
    for (const m of stop.memories) {
      const li = document.createElement('li')
      if (!go) {
        li.textContent = m.title // no link: e.g. on a shared trip page
        list.appendChild(li)
        continue
      }
      const a = document.createElement('a')
      a.href = `/memories/${m.id}`
      a.textContent = m.title
      a.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return // let new-tab clicks through
        e.preventDefault()
        go(`/memories/${m.id}`)
      })
      li.appendChild(a)
      list.appendChild(li)
    }
    section.append(h, meta, list)
    root.appendChild(section)
  }
  return root
}
