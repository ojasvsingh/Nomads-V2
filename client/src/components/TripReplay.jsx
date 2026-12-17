import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { loadMaplibre, MAP_STYLE_URL } from '../utils/loadMaplibre'
import { nearestLongitude } from '../utils/tripRoute'
import {
  buildTimeline, stateAt, cameraAt, nextChapterTime, previousChapterTime,
  photosToPreload, validPhotos, TIMING
} from '../utils/tripReplay'
import { formatDate } from '../utils/dates'
import { getCountryName, getFlagEmoji } from '../utils/countries'
import './TripMap.css' // pin style shared with the Map tab
import './TripReplay.css'

const STOP_ZOOM = 10
const PHONE_QUERY = '(max-width: 700px)'
const ROUTE_COLOR = '#c2664a' //  --terracotta
const GHOST_COLOR = '#2b3a4a' //  --navy
const CASING_COLOR = '#fdf8ee' // --paper

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const longDate = (d) => formatDate(d, { month: 'long', day: 'numeric', year: 'numeric' })
const shortDate = (d) => formatDate(d, { month: 'short', day: 'numeric', year: 'numeric' })

// Full-screen trip replay. Takes the trip (with its memories) as a prop and
// fetches nothing itself, so a public share page can reuse it.
//   trip     { name, startDate, endDate, countryCodes, memories: [...] }
//   onClose  called when the player should close
export default function TripReplay({ trip, onClose }) {
  const reducedMotion = useMemo(prefersReducedMotion, [])
  const timeline = useMemo(() => buildTimeline(trip, { reducedMotion }), [trip, reducedMotion])

  // ---- the one clock ----
  // Everything on screen is derived from timeRef by stateAt(); the frame loop
  // only advances it while playing. Pausing stops the clock, so the camera,
  // the line and the cards all freeze together and resume from the same spot.
  const timeRef = useRef(0)
  const playingRef = useRef(false)
  const speedRef = useRef(1)
  const dirtyRef = useRef(true) // redraw even while paused (after a seek or resize)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [ui, setUi] = useState(() => uiFor(stateAt(timeline, 0)))

  // ---- map ----
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const viewRef = useRef(null)
  const pinElsRef = useRef([]) // per route.pins
  const dotRef = useRef(null)
  const routeKeyRef = useRef('')
  const pinKeyRef = useRef('')
  const [mapStatus, setMapStatus] = useState('loading') // 'loading' | 'ready' | 'error'
  const fillRefs = useRef([]) // progress fill per bar piece
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  const play = useCallback(() => {
    if (timeRef.current >= timeline.total) timeRef.current = 0 // play again from the start
    playingRef.current = true
    dirtyRef.current = true
    setPlaying(true)
  }, [timeline])
  const pause = useCallback(() => {
    playingRef.current = false
    setPlaying(false)
  }, [])
  const togglePlay = useCallback(() => (playingRef.current ? pause() : play()), [play, pause])
  const seek = useCallback((t) => {
    timeRef.current = Math.max(0, Math.min(timeline.total, t))
    dirtyRef.current = true
    if (timeRef.current >= timeline.total) pause()
  }, [timeline, pause])
  const goNext = useCallback(() => seek(nextChapterTime(timeline, timeRef.current)), [seek, timeline])
  const goPrev = useCallback(() => seek(previousChapterTime(timeline, timeRef.current)), [seek, timeline])
  const toggleSpeed = useCallback(() => {
    speedRef.current = speedRef.current === 1 ? 2 : 1
    setSpeed(speedRef.current)
  }, [])

  // ---- draw one moment ----
  const render = useCallback((t) => {
    const state = stateAt(timeline, t)

    // Progress bar (direct DOM updates; no re-render per frame).
    timeline.pieces.forEach((piece, i) => {
      const el = fillRefs.current[i]
      if (!el) return
      const f = piece.end > piece.start ? (t - piece.start) / (piece.end - piece.start) : (t >= piece.end ? 1 : 0)
      el.style.transform = `scaleX(${Math.max(0, Math.min(1, f))})`
    })

    const map = mapRef.current
    const view = viewRef.current
    if (map && view) {
      const cam = cameraAt(timeline, state, view)
      map.jumpTo({ center: cam.center, zoom: cam.zoom })

      // Route drawn so far: redraw while a line is growing, otherwise only on change.
      const key = state.dot ? `t${t}` : `n${state.drawn.length}`
      if (key !== routeKeyRef.current) {
        routeKeyRef.current = key
        map.getSource('replay-route')?.setData(lines(state.drawn))
      }
      if (dotRef.current) {
        if (state.dot) {
          dotRef.current.marker.setLngLat(state.dot)
          dotRef.current.el.style.visibility = 'visible'
        } else {
          dotRef.current.el.style.visibility = 'hidden'
        }
      }

      // Pins: reached / current.
      const current = state.currentStop === null ? null : timeline.route.stops[state.currentStop].pinId
      const reachedPins = new Set([...state.reachedStops].map((i) => timeline.route.stops[i].pinId))
      const pinKey = `${current}|${[...reachedPins].join(',')}`
      if (pinKey !== pinKeyRef.current) {
        pinKeyRef.current = pinKey
        timeline.route.pins.forEach((pin, i) => {
          const el = pinElsRef.current[i]
          if (!el) return
          el.classList.toggle('is-reached', reachedPins.has(pin.id))
          el.classList.toggle('is-current', pin.id === current)
        })
      }
    }

    const next = uiFor(state)
    setUi((prev) => (prev.key === next.key ? prev : next))
    return state
  }, [timeline])

  // ---- frame loop ----
  useEffect(() => {
    let raf
    let last = performance.now()
    const frame = (now) => {
      const dt = Math.min(100, now - last) // a hidden tab or a slow frame never skips ahead
      last = now
      if (playingRef.current) {
        timeRef.current = Math.min(timeline.total, timeRef.current + dt * speedRef.current)
        if (timeRef.current >= timeline.total) {
          playingRef.current = false
          setPlaying(false)
        }
        dirtyRef.current = false
        render(timeRef.current)
      } else if (dirtyRef.current) {
        dirtyRef.current = false
        render(timeRef.current)
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [timeline, render])

  // ---- map setup and cleanup ----
  useEffect(() => {
    let cancelled = false
    let map = null
    const markers = []

    const insets = () => {
      // Keep the map's subject clear of the card and the controls.
      const el = containerRef.current
      const w = el?.clientWidth || window.innerWidth
      const h = el?.clientHeight || window.innerHeight
      return window.matchMedia?.(PHONE_QUERY)?.matches
        ? { top: 16, right: 16, left: 16, bottom: Math.round(h * 0.42) + 72 }
        : { top: 24, right: 24, left: Math.min(400, Math.round(w * 0.4)) + 40, bottom: 96 }
    }

    const measure = () => {
      if (!map) return
      map.setPadding(insets())
      const fit = (bounds) => map.cameraForBounds(bounds, { padding: 40 })
      const overview = fit(timeline.bounds)
      const midLon = (timeline.bounds[0][0] + timeline.bounds[1][0]) / 2
      const center = overview?.center
      viewRef.current = {
        // cameraForBounds may wrap the centre's longitude; keep it beside the
        // route's (unwrapped) longitudes so the camera never swings round the world.
        overview: center
          ? { center: [nearestLongitude(center.lng, midLon), center.lat], zoom: Math.min(overview.zoom, STOP_ZOOM) }
          : { center: [midLon, (timeline.bounds[0][1] + timeline.bounds[1][1]) / 2], zoom: 2 },
        stopZoom: STOP_ZOOM,
        legZooms: timeline.legCoords.map((coords) => {
          const lons = coords.map((c) => c[0])
          const lats = coords.map((c) => c[1])
          return fit([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]])?.zoom ?? STOP_ZOOM
        })
      }
      dirtyRef.current = true
    }

    loadMaplibre().then((maplibregl) => {
      if (cancelled || !containerRef.current) return
      try {
        map = new maplibregl.Map({
          container: containerRef.current,
          style: MAP_STYLE_URL,
          bounds: timeline.bounds,
          fitBoundsOptions: { padding: 40 },
          interactive: false, // the replay drives the camera
          attributionControl: { compact: true },
          fadeDuration: reducedMotion ? 0 : 300
        })
      } catch {
        setMapStatus('error')
        return
      }
      let loaded = false
      map.on('error', () => { if (!loaded && !cancelled) setMapStatus('error') })
      map.on('load', () => {
        if (cancelled) return
        loaded = true
        map.addSource('replay-ghost', { type: 'geojson', data: lines(timeline.legCoords) })
        map.addSource('replay-route', { type: 'geojson', data: lines([]) })
        map.addLayer({
          id: 'replay-ghost', type: 'line', source: 'replay-ghost',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': GHOST_COLOR, 'line-width': 2, 'line-opacity': 0.3, 'line-dasharray': [1, 2] }
        })
        map.addLayer({
          id: 'replay-route-casing', type: 'line', source: 'replay-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': CASING_COLOR, 'line-width': 7, 'line-opacity': 0.9 }
        })
        map.addLayer({
          id: 'replay-route', type: 'line', source: 'replay-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': ROUTE_COLOR, 'line-width': 4 }
        })

        pinElsRef.current = timeline.route.pins.map((pin) => {
          const el = document.createElement('div')
          el.className = 'trip-map-pin replay-pin'
          el.textContent = pin.numbers.join(', ')
          el.setAttribute('aria-hidden', 'true')
          markers.push(new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([pin.lon, pin.lat]).addTo(map))
          return el
        })
        const dot = document.createElement('div')
        dot.className = 'replay-dot'
        dot.style.visibility = 'hidden'
        dotRef.current = { el: dot, marker: new maplibregl.Marker({ element: dot, anchor: 'center' }).setLngLat([0, 0]).addTo(map) }
        markers.push(dotRef.current.marker)

        mapRef.current = map
        measure()
        map.on('resize', measure)
        setMapStatus('ready')
      })
    }).catch(() => {
      if (!cancelled) setMapStatus('error')
    })

    return () => {
      cancelled = true
      markers.forEach((m) => m.remove())
      map?.remove()
      mapRef.current = null
      viewRef.current = null
      dotRef.current = null
      pinElsRef.current = []
      routeKeyRef.current = ''
      pinKeyRef.current = ''
    }
  }, [timeline, reducedMotion])

  // Start once the map is ready (or has failed: the cards still play).
  const startedRef = useRef(false)
  useEffect(() => {
    if (mapStatus !== 'loading' && !startedRef.current) {
      startedRef.current = true
      play()
    }
  }, [mapStatus, play])

  // ---- keyboard, hidden tab, page scroll, focus ----
  const playButtonRef = useRef(null)
  useEffect(() => {
    const onKey = (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return
      if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); if (!e.repeat) togglePlay() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); goNext() }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); goPrev() }
      else if (e.key === 'Escape') { e.preventDefault(); closeRef.current() }
    }
    // Space on a focused button would also "click" it on keyup; keydown has handled it.
    const onKeyUp = (e) => { if (e.key === ' ' || e.key === 'Spacebar') e.preventDefault() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [togglePlay, goNext, goPrev])

  useEffect(() => {
    const onVisibility = () => { if (document.hidden) pause() }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [pause])

  useEffect(() => {
    const previousFocus = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    playButtonRef.current?.focus()
    return () => {
      document.body.style.overflow = previousOverflow
      previousFocus?.focus?.()
    }
  }, [])

  // ---- photos: load ahead, skip failures ----
  const [failed, setFailed] = useState(() => new Set())
  const preloadedRef = useRef(new Map())
  const markFailed = useCallback((url) => setFailed((prev) => (prev.has(url) ? prev : new Set(prev).add(url))), [])
  useEffect(() => {
    for (const url of ui.preload) {
      if (preloadedRef.current.has(url)) continue
      const img = new Image()
      img.onerror = () => markFailed(url)
      img.src = url
      preloadedRef.current.set(url, img)
    }
  }, [ui.preload, markFailed])

  const memory = ui.card.kind === 'memory' ? timeline.memories[ui.card.memoryIndex] : null

  return createPortal(
    <div className={`replay${reducedMotion ? ' replay-reduced' : ''}`} role="dialog" aria-modal="true" aria-label={`Trip replay: ${trip.name}`}>
      <div ref={containerRef} className="replay-map" />
      {mapStatus === 'loading' && <p className="replay-map-status" role="status">Loading map…</p>}
      {mapStatus === 'error' && <p className="replay-map-status replay-map-error" role="status">The map couldn't load, so this replay shows the memories only.</p>}

      <button type="button" className="replay-close" onClick={() => closeRef.current()} aria-label="Close trip replay">×</button>

      <div className="replay-card-wrap">
        <article key={ui.cardKey} className={`replay-card replay-card-${ui.card.kind}`} aria-live="polite">
          {ui.card.kind === 'intro' && <IntroCard trip={trip} summary={timeline.summary} />}
          {ui.card.kind === 'memory' && memory && (
            <MemoryCard memory={memory} photoIndex={ui.card.photoIndex} failed={failed} onPhotoError={markFailed} />
          )}
          {ui.card.kind === 'outro' && <OutroCard trip={trip} summary={timeline.summary} onPlayAgain={() => { seek(0); play() }} />}
        </article>
      </div>

      <div className="replay-controls">
        <div className="replay-progress" role="progressbar" aria-label="Replay progress"
          aria-valuemin={0} aria-valuemax={timeline.chapters.length} aria-valuenow={Math.max(0, Math.min(ui.chapterIndex + 1, timeline.chapters.length))}
          aria-valuetext={ui.chapterIndex < 0 ? 'Introduction' : ui.chapterIndex >= timeline.chapters.length ? 'Summary' : `Memory ${ui.chapterIndex + 1} of ${timeline.chapters.length}`}>
          {timeline.pieces.map((piece, i) => (
            <button
              key={i}
              type="button"
              tabIndex={-1}
              className={`replay-piece replay-piece-${piece.kind}`}
              style={{ flexGrow: Math.max(1, piece.end - piece.start) }}
              onClick={() => seek(piece.start)}
              aria-label={piece.label}
              title={piece.label}
            >
              <span ref={(el) => { fillRefs.current[i] = el }} className="replay-piece-fill" />
            </button>
          ))}
        </div>
        <div className="replay-buttons">
          <button type="button" className="replay-btn" onClick={goPrev} aria-label="Previous memory">⏮</button>
          <button ref={playButtonRef} type="button" className="replay-btn replay-btn-play" onClick={togglePlay}
            aria-label={playing ? 'Pause' : ui.ended ? 'Play again' : 'Play'}>
            {playing ? '❚❚' : '▶'}
          </button>
          <button type="button" className="replay-btn" onClick={goNext} aria-label="Next memory">⏭</button>
          <button type="button" className="replay-btn replay-btn-speed" onClick={toggleSpeed} aria-label={`Speed ${speed}x, switch to ${speed === 1 ? 2 : 1}x`}>
            {speed}x
          </button>
          <span className="replay-count" aria-hidden="true">
            {ui.chapterIndex < 0 ? 'Intro' : ui.chapterIndex >= timeline.chapters.length ? 'Summary' : `${ui.chapterIndex + 1} / ${timeline.chapters.length}`}
          </span>
        </div>
      </div>
    </div>,
    document.body
  )
}

// What React needs to re-render for; per-frame details (camera, line, dot,
// progress fill) are applied straight to the map and DOM instead.
function uiFor(state) {
  const c = state.card
  const cardKey = c.kind === 'memory' ? `m${c.memoryIndex}` : c.kind
  return {
    key: `${cardKey}|${c.photoIndex ?? ''}|${state.chapterIndex}|${state.ended}`,
    cardKey,
    card: c,
    chapterIndex: state.chapterIndex,
    ended: state.ended,
    preload: state.preload ?? []
  }
}

const lines = (coordsList) => ({
  type: 'FeatureCollection',
  features: coordsList.filter((c) => c.length > 1).map((coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }))
})

// ---------- cards ----------

function IntroCard({ trip, summary }) {
  const countries = (trip.countryCodes || []).map((c) => `${getFlagEmoji(c)} ${getCountryName(c)}`).join('  ')
  return (
    <>
      <p className="replay-kicker">Trip replay</p>
      <h2 className="replay-title">{trip.name}</h2>
      {trip.startDate && <p className="replay-meta">{shortDate(trip.startDate)} – {shortDate(trip.endDate)}</p>}
      {countries && <p className="replay-countries">{countries}</p>}
      <p className="replay-meta">{summary.stops} {summary.stops === 1 ? 'stop' : 'stops'} · {summary.memories} {summary.memories === 1 ? 'memory' : 'memories'}</p>
    </>
  )
}

function MemoryCard({ memory, photoIndex, failed, onPhotoError }) {
  // Up to 5 photos, one at a time. A photo that failed to load is skipped:
  // its turn shows the next photo that did load (or the last one, at the end).
  const all = validPhotos(memory).slice(0, TIMING.maxPhotos)
  const good = all.filter((url) => !failed.has(url))
  const shown = good.length && photoIndex !== null
    ? all.slice(photoIndex).find((url) => !failed.has(url)) ?? good[good.length - 1]
    : null
  return (
    <>
      {shown && (
        <div className="replay-photo">
          <img key={shown} src={shown} alt={memory.title} onError={() => onPhotoError(shown)} />
          {good.length > 1 && (
            <span className="replay-photo-count">{good.indexOf(shown) + 1} / {good.length}</span>
          )}
        </div>
      )}
      <h2 className="replay-title">{memory.title}</h2>
      <p className="replay-meta">
        {[memory.city, longDate(memory.visitedAt)].filter(Boolean).join(' · ')}
        {memory.latitude == null && <span className="replay-off-map"> · Not on the map</span>}
      </p>
      {memory.description && <p className="replay-journal">{memory.description}</p>}
    </>
  )
}

function OutroCard({ trip, summary, onPlayAgain }) {
  const items = [
    summary.days != null && [summary.days, summary.days === 1 ? 'day' : 'days'],
    [summary.stops, summary.stops === 1 ? 'stop' : 'stops'],
    [summary.countries, summary.countries === 1 ? 'country' : 'countries'],
    [summary.photos, summary.photos === 1 ? 'photo' : 'photos']
  ].filter(Boolean)
  return (
    <>
      <p className="replay-kicker">That's the trip</p>
      <h2 className="replay-title">{trip.name}</h2>
      <ul className="replay-summary">
        {items.map(([n, label]) => (
          <li key={label}><strong>{n}</strong><span>{label}</span></li>
        ))}
      </ul>
      <button type="button" className="btn btn-primary replay-again" onClick={onPlayAgain}>Play again</button>
    </>
  )
}
