import { useState } from 'react'
import { useNavigate, useLocation, Link } from 'react-router-dom'
import { createTrip } from '../api/trips'
import { savePlan } from '../api/explore'
import CountryMultiSelect from '../components/CountryMultiSelect'
import './MemoryFormPage.css'

const PLAN_NOTES_MAX = 8000 // the server's limit

// From Explore's "Edit details first", the page arrives with
// state.fromPlan = { conversationId, messageId, status, plan }. The form is
// filled in from the plan, and saving goes through the plan's save endpoint,
// so the plan is marked saved (and an already-saved trip from that chat is
// updated rather than copied).
export default function CreateTrip() {
  const navigate = useNavigate()
  const fromPlan = useLocation().state?.fromPlan || null
  const plan = fromPlan?.plan
  const updating = fromPlan?.status === 'update'
  const [form, setForm] = useState({
    name: plan?.name || '',
    startDate: plan?.startDate || '',
    endDate: plan?.endDate || '',
    isPublic: false,
    planNotes: plan?.itinerary || '',
  })
  const [countryCodes, setCountryCodes] = useState(plan?.countryCodes || [])
  const [error, setError] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target
    setForm((prev) => ({ ...prev, [name]: type === 'checkbox' ? checked : value }))
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError(null)
    if (countryCodes.length === 0) {
      setError('Select at least one country')
      return
    }
    setSubmitting(true)
    try {
      if (fromPlan) {
        const { isPublic, ...details } = form // trips saved from a plan start private
        const res = await savePlan(fromPlan.conversationId, fromPlan.messageId, { ...details, countryCodes })
        navigate(`/trips/${res.data.tripId}`)
      } else {
        const res = await createTrip({ ...form, countryCodes })
        navigate(`/trips/${res.data.id}`)
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Something went wrong')
    } finally {
      setSubmitting(false)
    }
  }

  const submitLabel = fromPlan ? (updating ? 'Update saved trip' : 'Save as trip') : 'Create Trip'

  return (
    <div className="page memory-form-page">
      {fromPlan && (
        <Link to={`/explore?chat=${fromPlan.conversationId}`} className="memory-back">← Back to the chat</Link>
      )}
      <header className="memory-form-header">
        <h1>{fromPlan ? (updating ? 'Update Your Trip' : 'Save Your Plan') : 'New Trip'}</h1>
        <p className="memory-form-subtitle">
          {fromPlan
            ? updating
              ? 'This updates the trip you already saved from this chat: its name, countries, dates and plan. Its memories, photos and sharing stay as they are.'
              : 'Check the details, then save it as a private trip. You can make it public later.'
            : 'Set up a trip to group memories under. You can add a cover photo later.'}
        </p>
      </header>
      <div className="card memory-form-card">
        <form className="memory-form" onSubmit={handleSubmit}>
          {error && <p className="error-text">{error}</p>}

          <div className="field">
            <label htmlFor="name">Trip Name</label>
            <input
              id="name"
              name="name"
              value={form.name}
              onChange={handleChange}
              placeholder="Backpacking South America"
              maxLength={fromPlan ? 100 : undefined}
              required
            />
          </div>

          <div className="field">
            <label>Countries</label>
            <CountryMultiSelect value={countryCodes} onChange={setCountryCodes} />
          </div>

          <div className="memory-form-row">
            <div className="field">
              <label htmlFor="startDate">Start Date</label>
              <input
                id="startDate"
                name="startDate"
                type="date"
                value={form.startDate}
                onChange={handleChange}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="endDate">End Date</label>
              <input
                id="endDate"
                name="endDate"
                type="date"
                value={form.endDate}
                min={form.startDate || undefined}
                onChange={handleChange}
                required
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="planNotes">Plan <span className="photo-count">(optional, markdown)</span></label>
            <textarea
              id="planNotes"
              name="planNotes"
              className="trip-plan-input"
              value={form.planNotes}
              onChange={handleChange}
              rows={fromPlan ? 14 : 6}
              maxLength={PLAN_NOTES_MAX}
              placeholder={'## Day 1\n- Arrive, check in\n- Evening walk'}
            />
          </div>

          {!fromPlan && (
            <label className="memory-form-toggle">
              <input type="checkbox" name="isPublic" checked={form.isPublic} onChange={handleChange} />
              Make this trip public
            </label>
          )}

          <button type="submit" className="btn btn-primary memory-form-submit" disabled={submitting}>
            {submitting ? 'Saving…' : submitLabel}
          </button>
        </form>
      </div>
    </div>
  )
}
