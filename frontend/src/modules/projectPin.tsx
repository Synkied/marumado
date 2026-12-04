import { useState } from 'react'
import { Icon } from '../components/Icon'
import { api } from '../lib/api'
import { useHub } from '../lib/hub'
import type { Project } from '../lib/types'

/** Pin or unpin a project in one click: pinned ones sit at the top of Projects and come first in search. */
export function PinButton({ project: p, labelled }: { project: Project; labelled?: boolean }) {
  const { refreshProjects } = useHub()
  const [busy, setBusy] = useState(false)
  const toggle = async () => {
    setBusy(true)
    try {
      await api(`projects/${p.id}`, { method: 'PATCH', json: { pinned: !p.pinned } })
      refreshProjects()
    } finally {
      setBusy(false)
    }
  }
  const what = p.pinned ? `Unpin ${p.name}` : `Pin ${p.name}: at the top of Projects and first in search`
  return (
    <button
      className={labelled ? 'btn btn--quiet' : `pin${p.pinned ? ' pin--on' : ''}`}
      type="button"
      onClick={toggle}
      disabled={busy}
      aria-pressed={p.pinned}
      title={what}
    >
      <Icon name="pin" size={16} />
      {labelled ? (p.pinned ? ' Unpin' : ' Pin') : <span className="sr-only">{what}</span>}
    </button>
  )
}
