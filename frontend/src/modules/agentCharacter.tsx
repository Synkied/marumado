import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Icon } from '../components/Icon'
import { LOOK_KEYS, lookWords } from '../components/kitchen'
import { lookOf, Pet, PetFace } from '../components/Pet'
import { nameOf, sourceOf } from '../lib/agents'
import { api } from '../lib/api'
import { useHub } from '../lib/hub'
import type { Agent } from '../lib/types'

const MAX_NAME = 40

/** Who an agent is: its name, and what it is drawn as. Its project remembers both for the agents to come. */
export function CharacterDialog({ agent: a, onClose }: { agent: Agent; onClose: () => void }) {
  const { refreshAgents } = useHub()
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(nameOf(a))
  const [look, setLook] = useState(lookOf(a))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      // A name left alone isn't sent: a look that comes with its own name then brings it.
      const typed = name.trim()
      await api(`agents/${a.pane_id}/character`, { method: 'PATCH', json: { source: sourceOf(a), look, ...(typed === nameOf(a) ? {} : { name: typed }) } })
      await refreshAgents()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save it.")
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="pmodal kadd whois"
      aria-labelledby="whois-title"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => e.target === dialog.current && onClose()}
    >
      <header className="pmodal__head">
        <h2 className="kadd__heading" id="whois-title">
          Name and look
        </h2>
        <button className="tool" type="button" onClick={onClose} aria-label="Close">
          <Icon name="close" size={18} />
        </button>
      </header>
      <form className="kadd__form" onSubmit={save}>
        <div className="pmodal__body kadd__body">
          <div className="whois__now">
            <PetFace look={look} status={a.status} size={84} />
            <label className="field">
              <span className="field__label">Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_NAME} autoComplete="off" placeholder="Its own name" />
              <span className="field__hint">{a.project ? `${a.project.name} remembers it for the next agent you open there.` : 'This folder remembers it for the next agent you open there.'}</span>
            </label>
          </div>
          <div className="whois__looks" role="group" aria-label="Look">
            {LOOK_KEYS.map((k) => (
              <button key={k} type="button" className="whois__look" aria-pressed={k === look} title={lookWords(k)} onClick={() => setLook(k)}>
                <PetFace look={k} status="done" size={56} />
                <span>{lookWords(k)}</span>
              </button>
            ))}
          </div>
          {error && (
            <p className="notice signal-text" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="kadd__bar">
          <button className="btn btn--quiet" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" type="submit" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </dialog>
  )
}

/** An agent's window in its heading, as the key that opens its name and look. */
export function CharacterKey({ agent: a, label, size }: { agent: Agent; label: string; size: number }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="agent-mark whois__key" aria-haspopup="dialog" onClick={() => setOpen(true)} title="Change its name or look">
        <Pet agent={a} size={size} />
        <span className="sr-only">
          {nameOf(a)}, {label}. Change its name or look
        </span>
      </button>
      {open && <CharacterDialog agent={a} onClose={() => setOpen(false)} />}
    </>
  )
}
