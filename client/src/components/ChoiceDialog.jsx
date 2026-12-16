import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import './ChoiceDialog.css'

// A small modal question with several answers.
//   title     heading
//   message   text under it
//   choices   [{ value, label, variant: 'primary' | 'secondary' }]
//   onChoose  called with the chosen value
//   onCancel  called for "Cancel", Escape or a click on the background
export default function ChoiceDialog({ title, message, choices, onChoose, onCancel }) {
  const boxRef = useRef(null)
  // Latest onCancel, so the effect below runs once even if the parent passes a new function.
  const cancelRef = useRef(onCancel)
  cancelRef.current = onCancel

  useEffect(() => {
    const previousFocus = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    boxRef.current?.querySelector('button')?.focus()

    // Escape cancels; Tab stays inside the dialog.
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        cancelRef.current()
      } else if (e.key === 'Tab') {
        const buttons = [...(boxRef.current?.querySelectorAll('button') || [])]
        if (buttons.length === 0) return
        const first = buttons[0]
        const last = buttons[buttons.length - 1]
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

  return createPortal(
    <div className="choice-dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onCancel() }}>
      <div
        ref={boxRef}
        className="choice-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="choice-dialog-title"
        aria-describedby="choice-dialog-message"
      >
        <h2 id="choice-dialog-title">{title}</h2>
        <p id="choice-dialog-message">{message}</p>
        <div className="choice-dialog-actions">
          {choices.map((c) => (
            <button
              key={c.value}
              type="button"
              className={`btn ${c.variant === 'primary' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => onChoose(c.value)}
            >
              {c.label}
            </button>
          ))}
          <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>,
    document.body
  )
}
