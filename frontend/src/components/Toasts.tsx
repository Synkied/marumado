import { useEffect, useRef, useState } from 'react'
import { dismiss, TOAST_MS, undo, useToasts, type Toast } from '../lib/toast'
import { Icon } from './Icon'
import './toasts.css'

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

function Note({ t }: { t: Toast }) {
  // Hovering or focusing a note holds it, so Undo never slips away under the pointer.
  const [held, setHeld] = useState(false)
  const left = useRef(TOAST_MS)
  useEffect(() => {
    if (held) return
    const start = Date.now()
    const timer = window.setTimeout(() => dismiss(t.id), left.current)
    return () => {
      window.clearTimeout(timer)
      left.current = Math.max(1500, left.current - (Date.now() - start))
    }
  }, [held, t.id])
  return (
    <li
      className={`toast${t.tone === 'error' ? ' toast--error' : ''}`}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span className="toast__text">{t.text}</span>
      {t.undo && (
        <button className="toast__undo" type="button" onClick={() => void undo(t.id)} title={`Undo (${mac ? '⌘' : 'Ctrl+'}Z)`}>
          Undo
        </button>
      )}
      <button className="toast__close" type="button" onClick={() => dismiss(t.id)}>
        <Icon name="close" size={14} />
        <span className="sr-only">Dismiss</span>
      </button>
    </li>
  )
}

/** The notes, at the foot of the page, newest last. */
export function Toasts() {
  const list = useToasts()
  return (
    <ol className="toasts" aria-live="polite" aria-label="Notifications">
      {list.map((t) => (
        <Note key={t.id} t={t} />
      ))}
    </ol>
  )
}
