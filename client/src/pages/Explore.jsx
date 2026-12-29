import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSearchParams, useNavigate, Link } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import ChoiceDialog from '../components/ChoiceDialog'
import { getFlagEmoji, getCountryName } from '../utils/countries'
import { formatDate } from '../utils/dates'
import {
  listConversations, getConversation, deleteConversation, sendExploreMessage, savePlan
} from '../api/explore'
import './Explore.css'

const MESSAGE_MAX = 1000 // the server's limit

const SUGGESTIONS = [
  '10 days of beaches in Southeast Asia for under $2,000',
  'Cosy rainy cities in Europe for a long weekend',
  'A first trip to Japan in spring, mixing cities and countryside',
]

// Credit lines for outside data a reply used (the server lists them in `sources`).
const SOURCE_CREDITS = {
  'open-meteo': { text: 'Weather data by Open-Meteo.com', href: 'https://open-meteo.com/' },
  openstreetmap: { text: '© OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright' },
}

const parseId = (v) => (v && /^\d+$/.test(v) ? Number(v) : null)
const errorText = (err, fallback) => err?.response?.data?.error || fallback

// Only the time for today's chats ("2:05 PM"); otherwise the date, "Dec 22"
// ("Mar 1, 2025" in another year). Both in the viewer's own time zone.
function whenLabel(value) {
  const d = new Date(value)
  const now = new Date()
  if (d.toDateString() === now.toDateString())
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return d.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' })
  })
}

// Links in Claude's replies open in a new tab.
// eslint-disable-next-line no-unused-vars
const MarkdownLink = ({ node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />

const planDays = (start, end) => Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1

// The plan Claude proposed with a reply, with a button to save it as a trip.
// plan.status: 'new' (saving creates a trip), 'update' (another plan from
// this chat was saved; saving updates that trip) or 'saved' (tripId).
function PlanCard({ plan, conversationId, messageId, onSaved }) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const days = planDays(plan.startDate, plan.endDate)
  const range = `${formatDate(plan.startDate, { month: 'short', day: 'numeric' })} – ${formatDate(plan.endDate, { month: 'short', day: 'numeric', year: 'numeric' })}`

  const save = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await savePlan(conversationId, messageId)
      onSaved(res.data.plans)
    } catch (err) {
      setError(errorText(err, "Couldn't save the trip. Please try again."))
    } finally {
      setBusy(false)
    }
  }

  const editFirst = () => navigate('/trips/new', {
    state: { fromPlan: { conversationId, messageId, status: plan.status, plan } },
  })

  return (
    <div className={`explore-plan${plan.status === 'saved' ? ' is-saved' : ''}`}>
      <span className="explore-plan-kicker">Trip plan</span>
      <h3 className="explore-plan-name">{plan.name}</h3>
      <p className="explore-plan-meta">
        {range} · {days} {days === 1 ? 'day' : 'days'}
      </p>
      <p className="explore-plan-meta">
        {plan.countryCodes.map((c) => `${getFlagEmoji(c)} ${getCountryName(c)}`).join(', ')}
      </p>

      {plan.status === 'saved' ? (
        <p className="explore-plan-saved">
          <span className="explore-plan-check">✓ Saved</span>
          <Link to={`/trips/${plan.tripId}`}>View trip →</Link>
        </p>
      ) : (
        <>
          {plan.status === 'update' && (
            <p className="explore-plan-note">
              You've already saved a plan from this chat as <Link to={`/trips/${plan.tripId}`}>a trip</Link>. Saving
              this one updates that trip's name, countries, dates and plan.
            </p>
          )}
          <div className="explore-plan-actions">
            <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>
              {busy ? 'Saving…' : plan.status === 'update' ? 'Update saved trip' : 'Save as trip'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={editFirst} disabled={busy}>
              Edit details first
            </button>
          </div>
        </>
      )}
      {error && <p className="error-text explore-plan-error" role="alert">{error}</p>}
    </div>
  )
}

export default function Explore() {
  const [searchParams, setSearchParams] = useSearchParams()
  const activeId = parseId(searchParams.get('chat'))

  const [conversations, setConversations] = useState([])
  const [listState, setListState] = useState('loading') // loading | ready | error
  const [listOpen, setListOpen] = useState(false)        // phones only
  const [listError, setListError] = useState(null)

  const [thread, setThread] = useState(null)            // { id, messages } for the open chat
  const [threadState, setThreadState] = useState('idle') // idle | loading | ready | notfound | error

  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [waited, setWaited] = useState(0)                 // seconds since the message was sent
  const [pending, setPending] = useState(null)          // { conversationId, text } while Claude answers
  const [sendError, setSendError] = useState(null)      // { text, full }
  const [confirmDelete, setConfirmDelete] = useState(null)

  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId
  const scrollRef = useRef(null)
  const inputRef = useRef(null)
  const newReplyRef = useRef(null)
  const scrollTo = useRef(null) // 'bottom' | 'reply' — applied after the next render

  const active = conversations.find((c) => c.id === activeId)

  useEffect(() => {
    listConversations()
      .then((res) => { setConversations(res.data); setListState('ready') })
      .catch(() => setListState('error'))
  }, [])

  // Count the seconds while Claude works: tool answers can take a while.
  useEffect(() => {
    if (!sending) return
    const started = Date.now()
    setWaited(0)
    const timer = setInterval(() => setWaited(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [sending])

  // A plan was saved: every plan card in the chat may change (saved, update, new).
  const applyPlanStatuses = (conversationId, plans) => {
    setThread((prev) => {
      if (!prev || prev.id !== conversationId) return prev
      return {
        ...prev,
        messages: prev.messages.map((m) => {
          const p = m.plan && plans.find((x) => x.messageId === m.id)
          return p ? { ...m, plan: { ...m.plan, status: p.status, tripId: p.tripId } } : m
        }),
      }
    })
  }

  // Load the open chat (unless it's the one we already have, e.g. just created).
  useEffect(() => {
    setSendError(null)
    if (!activeId) { setThread(null); setThreadState('idle'); return }
    if (thread?.id === activeId) return
    let cancelled = false
    setThreadState('loading')
    getConversation(activeId)
      .then((res) => {
        if (cancelled) return
        scrollTo.current = 'bottom'
        setThread({ id: res.data.id, messages: res.data.messages })
        setThreadState('ready')
      })
      .catch((err) => { if (!cancelled) setThreadState(err.response?.status === 404 ? 'notfound' : 'error') })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  useLayoutEffect(() => {
    const box = scrollRef.current
    if (!box || !scrollTo.current) return
    if (scrollTo.current === 'reply' && newReplyRef.current) {
      box.scrollTop = Math.max(0, newReplyRef.current.offsetTop - box.offsetTop - 16)
    } else {
      box.scrollTop = box.scrollHeight
    }
    scrollTo.current = null
  })

  // The input grows with its text, up to a few lines.
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [draft])

  const openChat = (id) => {
    setListOpen(false)
    if (id === activeId) return
    setSearchParams(id ? { chat: String(id) } : {})
  }

  const newChat = () => {
    openChat(null)
    setDraft('')
    setTimeout(() => inputRef.current?.focus(), 0)
  }

  const send = async () => {
    const text = draft.trim()
    if (!text || sending || text.length > MESSAGE_MAX) return
    const targetId = activeId // null starts a new chat
    setSending(true)
    setSendError(null)
    setPending({ conversationId: targetId, text })
    setDraft('')
    scrollTo.current = 'bottom'
    try {
      const res = await sendExploreMessage(text, targetId)
      const { conversation, messages } = res.data
      setConversations((prev) => [conversation, ...prev.filter((c) => c.id !== conversation.id)])
      if (activeIdRef.current === targetId) {
        scrollTo.current = 'reply'
        setThread((prev) => ({
          id: conversation.id,
          messages: [...(targetId && prev?.id === targetId ? prev.messages : []), ...messages],
        }))
        setThreadState('ready')
        if (!targetId) setSearchParams({ chat: String(conversation.id) })
      }
    } catch (err) {
      const status = err.response?.status
      if (targetId && status === 404) {
        setConversations((prev) => prev.filter((c) => c.id !== targetId))
        if (activeIdRef.current === targetId) setThreadState('notfound')
      } else if (activeIdRef.current === targetId) {
        setDraft((d) => d || text) // give the message back to edit or resend
        setSendError({
          text: errorText(err, 'Something went wrong. Please try again.'),
          full: err.response?.data?.code === 'CONVERSATION_FULL',
        })
      }
    } finally {
      setSending(false)
      setPending(null)
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  const doDelete = async () => {
    const c = confirmDelete
    setConfirmDelete(null)
    setListError(null)
    try {
      await deleteConversation(c.id)
    } catch (err) {
      if (err.response?.status !== 404) {
        setListError(errorText(err, "Couldn't delete that chat. Please try again."))
        return
      }
    }
    setConversations((prev) => prev.filter((x) => x.id !== c.id))
    if (c.id === activeId) {
      setThread(null)
      openChat(null)
    }
  }

  const messages = thread && thread.id === activeId ? thread.messages : []
  const showPending = pending && pending.conversationId === activeId
  const lastAssistantIndex = messages.map((m) => m.role).lastIndexOf('assistant')
  const isEmptyNewChat = !activeId && !showPending
  const chatTitle = activeId ? (active?.title || 'Chat') : 'New chat'
  const remaining = MESSAGE_MAX - draft.length

  return (
    <div className="page explore-page">
      <header className="explore-header">
        <h1>Explore</h1>
        <p className="explore-subtitle">
          Chat with Claude to plan your next trip. It knows where you've already been.
        </p>
      </header>

      <div className={`explore-chat${listOpen ? ' is-list-open' : ''}`}>
        <aside className="explore-sidebar card" id="explore-chat-list" aria-label="Your chats">
          <button type="button" className="btn btn-navy explore-new" onClick={newChat}>+ New chat</button>
          {listError && <p className="error-text explore-list-error" role="alert">{listError}</p>}
          {listState === 'loading' && <p className="explore-list-note">Loading chats…</p>}
          {listState === 'error' && <p className="explore-list-note">Couldn't load your chats. Refresh to try again.</p>}
          {listState === 'ready' && conversations.length === 0 && (
            <p className="explore-list-note">No chats yet. Your conversations will appear here.</p>
          )}
          {conversations.length > 0 && (
            <ul className="explore-list">
              {conversations.map((c) => (
                <li key={c.id} className={`explore-list-item${c.id === activeId ? ' is-active' : ''}`}>
                  <button
                    type="button"
                    className="explore-list-open"
                    onClick={() => openChat(c.id)}
                    aria-current={c.id === activeId ? 'page' : undefined}
                  >
                    <span className="explore-list-title">{c.title}</span>
                    <span className="explore-list-date">{whenLabel(c.updatedAt)}</span>
                  </button>
                  <button
                    type="button"
                    className="explore-list-delete"
                    onClick={() => setConfirmDelete(c)}
                    aria-label={`Delete chat “${c.title}”`}
                    title="Delete chat"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="explore-thread card" aria-label={chatTitle}>
          <div className="explore-thread-head">
            <button
              type="button"
              className="btn btn-secondary explore-list-toggle"
              onClick={() => setListOpen((o) => !o)}
              aria-expanded={listOpen}
              aria-controls="explore-chat-list"
            >
              ☰ Chats{conversations.length ? ` (${conversations.length})` : ''}
            </button>
            <h2 className="explore-thread-title">{chatTitle}</h2>
          </div>

          <div className="explore-messages" ref={scrollRef} aria-live="polite">
            {threadState === 'loading' && <p className="explore-thread-note">Loading chat…</p>}
            {threadState === 'error' && <p className="explore-thread-note">Couldn't load this chat. Please try again.</p>}
            {threadState === 'notfound' && (
              <div className="explore-thread-note">
                <p>This chat doesn't exist any more.</p>
                <button type="button" className="btn btn-primary" onClick={newChat}>Start a new chat</button>
              </div>
            )}

            {isEmptyNewChat && (
              <div className="explore-welcome">
                <p className="explore-welcome-lead">Where to next? Describe the trip you have in mind.</p>
                <div className="explore-suggestions">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="explore-suggestion"
                      onClick={() => { setDraft(s); inputRef.current?.focus() }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m, i) => (
              <div
                key={m.id}
                ref={i === lastAssistantIndex ? newReplyRef : undefined}
                className={`explore-msg explore-msg-${m.role}`}
              >
                <span className="explore-msg-who">{m.role === 'user' ? 'You' : 'Claude'}</span>
                {m.role === 'assistant' && m.tools?.length > 0 && (
                  <ul className="explore-tools" aria-label="What Claude looked at">
                    {m.tools.map((t) => <li key={t.name} className="explore-tool-chip">{t.label}</li>)}
                  </ul>
                )}
                {m.role === 'user' ? (
                  <p className="explore-msg-text">{m.text}</p>
                ) : (
                  <div className="explore-reply">
                    <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: MarkdownLink }}>{m.text}</ReactMarkdown>
                  </div>
                )}
                {m.role === 'assistant' && m.plan && (
                  <PlanCard
                    plan={m.plan}
                    conversationId={thread.id}
                    messageId={m.id}
                    onSaved={(plans) => applyPlanStatuses(thread.id, plans)}
                  />
                )}
                {m.role === 'assistant' && m.sources?.some((s) => SOURCE_CREDITS[s]) && (
                  <p className="explore-credits">
                    {m.sources.filter((s) => SOURCE_CREDITS[s]).map((s) => (
                      <a key={s} href={SOURCE_CREDITS[s].href} target="_blank" rel="noopener noreferrer">{SOURCE_CREDITS[s].text}</a>
                    ))}
                  </p>
                )}
              </div>
            ))}

            {showPending && (
              <>
                <div className="explore-msg explore-msg-user">
                  <span className="explore-msg-who">You</span>
                  <p className="explore-msg-text">{pending.text}</p>
                </div>
                <div className="explore-msg explore-msg-assistant is-thinking">
                  <span className="explore-msg-who">Claude</span>
                  <p className="explore-thinking" role="status">
                    Working on it<span aria-hidden="true" className="explore-dots" />{' '}
                    <span className="explore-waited">{waited}s</span>
                  </p>
                </div>
              </>
            )}
          </div>

          {sendError && (
            <div className="error-text explore-send-error" role="alert">
              <span>{sendError.text}</span>
              {sendError.full && (
                <button type="button" className="btn btn-primary" onClick={newChat}>Start a new chat</button>
              )}
            </div>
          )}

          {threadState !== 'notfound' && (
            <form
              className="explore-compose"
              onSubmit={(e) => { e.preventDefault(); send() }}
            >
              <label htmlFor="explore-input" className="visually-hidden">Message</label>
              <textarea
                id="explore-input"
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={sending ? 'Thinking…' : activeId ? 'Reply…' : 'Describe your dream trip…'}
                rows={1}
                maxLength={MESSAGE_MAX}
                disabled={sending || threadState === 'loading'}
                aria-describedby="explore-hint"
              />
              <button
                type="submit"
                className="btn btn-primary explore-send"
                disabled={sending || !draft.trim() || threadState === 'loading'}
              >
                {sending ? 'Thinking…' : 'Send'}
              </button>
              <p id="explore-hint" className="explore-hint">
                <span>Enter to send · Shift+Enter for a new line</span>
                {remaining <= 100 && (
                  <span className={`explore-count${remaining <= 0 ? ' is-full' : ''}`}>{draft.length} / {MESSAGE_MAX}</span>
                )}
              </p>
            </form>
          )}
        </section>
      </div>

      {confirmDelete && (
        <ChoiceDialog
          title="Delete this chat?"
          message={`“${confirmDelete.title}” and all its messages will be deleted. This can't be undone.`}
          choices={[{ value: 'delete', label: 'Delete chat', variant: 'primary' }]}
          onChoose={doDelete}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </div>
  )
}
