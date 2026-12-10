import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './Icon'

/** A ⋯ key opening a small menu: what is used rarely or ends something, kept away from what you use every minute.
    Escape or a click elsewhere closes it. Items are `btn agent-more__item` keys; a destructive one still asks twice. */
export function MoreMenu({ children, label }: { children: ReactNode; label: string }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  return (
    <div className="agent-more" ref={ref}>
      <button type="button" className="tool" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} title={label}>
        <Icon name="more" size={18} />
        <span className="sr-only">{label}</span>
      </button>
      {open && (
        <div className="agent-more__menu" role="group" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  )
}
