import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { updateTrip, createShareLink, regenerateShareLink, stopSharing } from '../api/trips'
import { shareUrl } from '../api/share'
import './ChoiceDialog.css'
import './ShareTripDialog.css'

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

// Share a trip by link.
//   trip       the trip as the trip page has it (with memories)
//   onChanged  called after anything changes, so the page can reload the trip
//   onClose
export default function ShareTripDialog({ trip, onChanged, onClose }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [copied, setCopied] = useState(false)
  const [confirmNew, setConfirmNew] = useState(false)
  // The server's view once it has answered; until then, the page's.
  const [status, setStatus] = useState(null)
  const boxRef = useRef(null)
  const linkRef = useRef(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  const memories = trip.memories || []
  const privateCount = memories.filter((m) => !m.isPublic).length
  const isPublic = status ? status.isPublic : trip.isPublic
  const token = status ? status.shareToken : trip.shareToken
  const total = status ? status.totalMemories : memories.length
  const publicCount = status ? status.publicMemories : memories.length - privateCount

  // Focus inside the dialog, Escape closes, Tab stays inside, page doesn't scroll.
  useEffect(() => {
    const previousFocus = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    boxRef.current?.querySelector('button, input')?.focus()
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeRef.current() }
      else if (e.key === 'Tab') {
        const items = [...(boxRef.current?.querySelectorAll('button:not([disabled]), input') || [])]
        if (!items.length) return
        const first = items[0]
        const last = items[items.length - 1]
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
      previousFocus?.focus?.()
    }
  }, [])

  const run = async (action) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(err.response?.data?.error || 'Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  // Private trip: make it public (memories too, if chosen), then create the link.
  const makePublicAndShare = (makeMemoriesPublic) => run(async () => {
    await updateTrip(trip.id, { isPublic: true, makeMemoriesPublic })
    const res = await createShareLink(trip.id)
    setStatus(res.data)
    onChanged?.()
  })
  const createLink = () => run(async () => { setStatus((await createShareLink(trip.id)).data); onChanged?.() })
  const newLink = () => run(async () => {
    setStatus((await regenerateShareLink(trip.id)).data)
    setConfirmNew(false)
    setCopied(false)
    onChanged?.()
  })
  const turnOff = () => run(async () => { setStatus((await stopSharing(trip.id)).data); setCopied(false); onChanged?.() })

  const copy = async () => {
    const url = shareUrl(token)
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      // Older browsers, or a page that isn't HTTPS: select it for the user.
      linkRef.current?.select()
      try { document.execCommand('copy') } catch { /* the text is selected; they can copy it */ }
    }
    setCopied(true)
  }

  let body
  if (!isPublic) {
    body = (
      <>
        <p>
          Only public trips can be shared. Make this trip public to get a link anyone can open, no account needed.
        </p>
        {privateCount > 0 && (
          <p>
            {privateCount} of its {plural(total, 'memory', 'memories')} {privateCount === 1 ? 'is' : 'are'} private.
            Make {privateCount === 1 ? 'it' : 'them'} public too, or keep {privateCount === 1 ? 'it' : 'them'} hidden from the shared page?
          </p>
        )}
        <div className="choice-dialog-actions">
          {privateCount > 0 ? (
            <>
              <button type="button" className="btn btn-primary" onClick={() => makePublicAndShare(true)} disabled={busy}>Make all public</button>
              <button type="button" className="btn btn-secondary" onClick={() => makePublicAndShare(false)} disabled={busy}>Only the trip</button>
            </>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => makePublicAndShare(false)} disabled={busy}>Make public and get link</button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        </div>
      </>
    )
  } else if (!token) {
    body = (
      <>
        <p>Anyone with the link can see this trip and its public memories, without an account. You can turn the link off at any time.</p>
        <div className="choice-dialog-actions">
          <button type="button" className="btn btn-primary" onClick={createLink} disabled={busy}>Create link</button>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        </div>
      </>
    )
  } else {
    body = (
      <>
        <div className="share-link-row">
          <input ref={linkRef} type="text" readOnly value={shareUrl(token)} aria-label="Share link" onFocus={(e) => e.target.select()} />
          <button type="button" className="btn btn-navy" onClick={copy}>{copied ? 'Copied!' : 'Copy'}</button>
        </div>
        <p className="share-count">
          {publicCount} of {plural(total, 'memory', 'memories')} {publicCount === 1 ? 'is' : 'are'} public and will be shown.
          {publicCount < total && ' Private memories stay hidden.'}
        </p>
        {confirmNew ? (
          <div className="share-confirm">
            <p>The current link will stop working. Anyone you've sent it to will need the new one.</p>
            <div className="choice-dialog-actions">
              <button type="button" className="btn btn-primary" onClick={newLink} disabled={busy}>Make a new link</button>
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmNew(false)}>Keep this link</button>
            </div>
          </div>
        ) : (
          <div className="choice-dialog-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmNew(true)} disabled={busy}>Make a new link</button>
            <button type="button" className="btn btn-danger" onClick={turnOff} disabled={busy}>Turn off link</button>
            <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
          </div>
        )}
      </>
    )
  }

  return createPortal(
    <div className="choice-dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={boxRef} className="choice-dialog share-dialog" role="dialog" aria-modal="true" aria-labelledby="share-dialog-title">
        <h2 id="share-dialog-title">Share “{trip.name}”</h2>
        {body}
        {error && <p className="error-text" role="alert">{error}</p>}
        {copied && <p className="share-copied" role="status">Link copied.</p>}
      </div>
    </div>,
    document.body
  )
}
