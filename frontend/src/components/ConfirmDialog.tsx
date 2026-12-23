import { useEffect, useRef } from 'react'

interface Props {
  title: string
  message: React.ReactNode
  confirmLabel: string
  busy?: boolean
  error?: string
  onConfirm: () => void
  onCancel: () => void
  children?: React.ReactNode
}

export default function ConfirmDialog({ title, message, confirmLabel, busy, error, onConfirm, onCancel, children }: Props) {
  const cardRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const card = cardRef.current
    if (card) {
      const autofocus = card.querySelector<HTMLElement>('[autofocus]')
      const first = card.querySelector<HTMLElement>('input, select, textarea, button, [tabindex]:not([tabindex="-1"])')
      ;(autofocus || first || card).focus?.()
    }
    const focusables = () => {
      const root = cardRef.current
      if (!root) return [] as HTMLElement[]
      return Array.from(root.querySelectorAll<HTMLElement>('input, select, textarea, button, a[href], [tabindex]:not([tabindex="-1"])'))
        .filter((el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true')
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault()
        onCancel()
        return
      }
      if (e.key === 'Tab') {
        const items = focusables()
        if (items.length === 0) return
        const firstEl = items[0]
        const lastEl = items[items.length - 1]
        if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault()
          lastEl.focus()
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault()
          firstEl.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (previous && document.contains(previous)) previous.focus?.()
    }
  }, [busy, onCancel])

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel()
      }}
    >
      <div className="modal-card" ref={cardRef} tabIndex={-1}>
        <div className="modal-title">{title}</div>
        <div className="modal-body">{message}</div>
        {children}
        {error && <p className="error modal-error" role="alert">{error}</p>}
        <div className="row modal-actions">
          <button type="button" className="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn-danger" onClick={onConfirm} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
