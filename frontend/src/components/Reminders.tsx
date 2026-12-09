import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import { desktop, inDesktop } from '../lib/desktop'
import { canNotify } from '../lib/notify'
import { dateTimeInputs, fromInputs, parsePresets, presetsText, spanLabel, untilLabel, whenLabel, type Reminder, type RemindersReply } from '../lib/reminders'
import { toast } from '../lib/toast'
import { usePoll } from '../lib/usePoll'
import { CountBadge } from './CountBadge'
import { Icon } from './Icon'
import './reminders.css'

const POLL_MS = 30_000

/** A soft two-note chime, so a reminder is heard as well as seen. Browsers allow it once the page has been used. */
function chime() {
  try {
    const ctx = new AudioContext()
    ;[880, 660].forEach((hz, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      const at = ctx.currentTime + i * 0.22
      osc.frequency.value = hz
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(0.12, at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5)
      osc.connect(gain).connect(ctx.destination)
      osc.start(at)
      osc.stop(at + 0.55)
    })
    window.setTimeout(() => void ctx.close(), 1500)
  } catch {
    /* no sound here */
  }
}

/** Says a reminder is due outside the page: the desktop app's own notification, or the browser's when allowed. */
function notify(r: Reminder) {
  if (inDesktop) {
    void desktop('remind', { text: r.text }).catch(() => undefined)
    return
  }
  if (!canNotify() || Notification.permission !== 'granted') return
  // The same tag in every tab open on Marumado: one notification between them.
  const n = new Notification('Reminder', { body: r.text, tag: `marumado:reminder:${r.id}:${r.due_at}`, requireInteraction: true })
  n.onclick = () => {
    window.focus()
    n.close()
  }
}

/** The moment, ticking on each minute, and at once when a reminder falls due. */
function useNow(next: number | null): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(id)
  }, [])
  useEffect(() => {
    if (next === null) return
    // setTimeout holds 24.8 days at most; the minute tick covers what lies further.
    const wait = next - Date.now()
    if (wait > 2 ** 31 - 1) return
    const id = window.setTimeout(() => setNow(Date.now()), Math.max(0, wait) + 50)
    return () => window.clearTimeout(id)
  }, [next])
  return now
}

/** The reminders due now, pinned under the top bar until each is marked done or put off. */
function DueCards({ due, snooze, onDone, onSnooze }: { due: Reminder[]; snooze: number; onDone: (r: Reminder) => void; onSnooze: (r: Reminder, min: number) => void }) {
  if (!due.length) return null
  return (
    <ol className="reminder-due" aria-label="Reminders due">
      {due.map((r) => (
        <li key={r.id} className="reminder-due__card" role="alert">
          <Icon name="alarm" size={20} className="reminder-due__icon" />
          <span className="reminder-due__body">
            <span className="reminder-due__text">{r.text}</span>
            <span className="reminder-due__when">{whenLabel(r.due_at)}</span>
          </span>
          <button className="btn btn--quiet" type="button" onClick={() => onSnooze(r, snooze)} title={`Remind me again in ${spanLabel(snooze)}`}>
            +{spanLabel(snooze)}
          </button>
          <button className="btn" type="button" onClick={() => onDone(r)}>
            <Icon name="check" size={16} /> Done
          </button>
        </li>
      ))}
    </ol>
  )
}

/** The quick picks, written as "10m, 30m, 1h, 1d". */
function PresetsEditor({ presets, onSaved, onClose }: { presets: number[]; onSaved: () => void; onClose: () => void }) {
  const [text, setText] = useState(() => presetsText(presets))
  const [error, setError] = useState('')
  const save = async (e: FormEvent) => {
    e.preventDefault()
    const parsed = parsePresets(text)
    if (!parsed) return setError('Write spans of time, like 10m, 1h30, 2d, separated by commas.')
    try {
      await api('reminders/presets', { method: 'PUT', json: { presets: parsed } })
      onSaved()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <form className="reminders__presets-edit" onSubmit={save}>
      <span className="field reminders__grow">
        <input value={text} onChange={(e) => (setText(e.target.value), setError(''))} aria-label="Quick picks" placeholder="10m, 30m, 1h, 1d" autoFocus />
      </span>
      <button className="btn" type="submit">
        Save
      </button>
      <button className="btn btn--quiet" type="button" onClick={onClose}>
        Cancel
      </button>
      {error ? <p className="reminders__hint signal-text">{error}</p> : <p className="reminders__fine">Minutes (m), hours (h) or days (d), up to 8.</p>}
    </form>
  )
}

/** The alarm key in the top bar and its menu: say what, pick "in 10 min" or a day and time, and the list of what is
    coming. A reminder that falls due rings (a notification, a chime) and stays pinned under the bar until done. */
export function Reminders() {
  const { data, refresh } = usePoll<RemindersReply>('reminders', POLL_MS, true)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [at, setAt] = useState(() => dateTimeInputs(new Date(Date.now() + 3_600_000)))
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  const pending = useMemo(() => (data?.reminders ?? []).filter((r) => !r.done_at), [data])
  const nextDue = useMemo(() => {
    const later = pending.map((r) => Date.parse(r.due_at)).filter((t) => t > Date.now())
    return later.length ? Math.min(...later) : null
  }, [pending])
  const now = useNow(nextDue)
  const due = pending.filter((r) => Date.parse(r.due_at) <= now)
  const coming = pending.filter((r) => Date.parse(r.due_at) > now)
  const presets = data?.presets ?? [10, 30, 60]

  // Ring once for each reminder as it falls due (again after it is put off). The first listing rings too: a reminder
  // that fell due while no page was open is still news.
  const rung = useRef(new Set<string>())
  useEffect(() => {
    const fresh = due.filter((r) => !rung.current.has(`${r.id}@${r.due_at}`))
    if (!fresh.length) return
    fresh.forEach((r) => rung.current.add(`${r.id}@${r.due_at}`))
    fresh.forEach(notify)
    chime()
  }, [due])

  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  const openMenu = () => {
    setAt(dateTimeInputs(new Date(Math.ceil((Date.now() + 3_600_000) / 900_000) * 900_000)))
    setError('')
    setEditing(false)
    setOpen(true)
    window.setTimeout(() => input.current?.focus(), 0)
  }

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await f()
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const create = (when: { in_minutes: number } | { due_at: string }) => {
    if (!text.trim()) {
      setError('Say what to be reminded of first.')
      input.current?.focus()
      return
    }
    // The first reminder asks once for the browser's notifications, so it can ring while you look elsewhere.
    if (!inDesktop && canNotify() && Notification.permission === 'default') void Notification.requestPermission()
    void run(async () => {
      const r = await api<Reminder>('reminders', { method: 'POST', json: { text: text.trim(), ...when } })
      setText('')
      toast({ text: `Reminder set for ${whenLabel(r.due_at)} (${untilLabel(r.due_at)})` })
    })
  }

  const atTime = (e: FormEvent) => {
    e.preventDefault()
    const iso = fromInputs(at.date, at.time)
    if (!iso) return setError('Pick a day and a time.')
    if (Date.parse(iso) <= Date.now()) return setError('That time has passed.')
    create({ due_at: iso })
  }

  const done = (r: Reminder) =>
    void run(async () => {
      await api(`reminders/${r.id}`, { method: 'PATCH', json: { done: true } })
      toast({
        text: `Done: ${r.text}`,
        undo: async () => {
          await api(`reminders/${r.id}`, { method: 'PATCH', json: { done: false } })
          await refresh()
        },
      })
    })

  const snooze = (r: Reminder, min: number) =>
    void run(async () => {
      await api(`reminders/${r.id}`, { method: 'PATCH', json: { in_minutes: min } })
      toast({ text: `Reminding you again in ${spanLabel(min)}` })
    })

  const remove = (r: Reminder) =>
    void run(async () => {
      await api(`reminders/${r.id}`, { method: 'DELETE' })
      toast({
        text: `Removed: ${r.text}`,
        undo: async () => {
          await api('reminders', { method: 'POST', json: { text: r.text, due_at: r.due_at } })
          await refresh()
        },
      })
    })

  const label = due.length ? `${due.length} reminder${due.length === 1 ? '' : 's'} due` : coming.length ? `Next reminder ${untilLabel(coming[0].due_at, now)}: ${coming[0].text}` : 'Reminders'

  return (
    <div className="reminders" ref={box}>
      <button
        className={`stream reminders__key${open ? ' stream--on' : ''}${coming.length && !open ? ' reminders__key--set' : ''}`}
        type="button"
        onClick={open ? () => setOpen(false) : openMenu}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={label}
      >
        <Icon name="alarm" size={18} />
        <CountBadge n={due.length} />
        <span className="sr-only">{label}</span>
      </button>
      {open && (
        <div className="reminders__menu" role="dialog" aria-label="Reminders">
          <section className="reminders__section">
            <h3 className="reminders__label">Remind me</h3>
            <span className="field">
              <input ref={input} value={text} onChange={(e) => (setText(e.target.value), setError(''))} placeholder="What about?" aria-label="What to be reminded of" maxLength={300} />
            </span>
            <div className="reminders__picks" role="group" aria-label="In">
              {presets.map((min) => (
                <button key={min} type="button" className="reminders__pick" disabled={busy} onClick={() => create({ in_minutes: min })} title={`Remind me in ${spanLabel(min)}`}>
                  in {spanLabel(min)}
                </button>
              ))}
              {!editing && (
                <button type="button" className="reminders__pick reminders__pick--edit" onClick={() => setEditing(true)} title="Change the quick picks">
                  <Icon name="edit" size={14} />
                  <span className="sr-only">Change the quick picks</span>
                </button>
              )}
            </div>
            {editing && <PresetsEditor presets={presets} onSaved={() => void refresh()} onClose={() => setEditing(false)} />}
            <form className="reminders__at" onSubmit={atTime}>
              <span className="field reminders__grow">
                <input type="date" value={at.date} onChange={(e) => setAt({ ...at, date: e.target.value })} aria-label="Day" required />
              </span>
              <span className="field">
                <input type="time" value={at.time} onChange={(e) => setAt({ ...at, time: e.target.value })} aria-label="Time" required />
              </span>
              <button className="btn" type="submit" disabled={busy}>
                Set
              </button>
            </form>
            {error && <p className="reminders__hint signal-text">{error}</p>}
          </section>
          <section className="reminders__section">
            <h3 className="reminders__label">Coming</h3>
            {pending.length ? (
              <ul className="reminders__list">
                {[...due, ...coming].map((r) => {
                  const late = Date.parse(r.due_at) <= now
                  return (
                    <li key={r.id} className={`reminders__item${late ? ' is-due' : ''}`}>
                      <span className="reminders__text">{r.text}</span>
                      <span className="reminders__when" title={new Date(r.due_at).toLocaleString()}>
                        {whenLabel(r.due_at, new Date(now))} · {untilLabel(r.due_at, now)}
                      </span>
                      <button className="reminders__act" type="button" disabled={busy} onClick={() => done(r)} title="Done">
                        <Icon name="check" size={16} />
                        <span className="sr-only">Done</span>
                      </button>
                      <button className="reminders__act" type="button" disabled={busy} onClick={() => remove(r)} title="Remove">
                        <Icon name="trash" size={16} />
                        <span className="sr-only">Remove</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="reminders__hint">Nothing coming.</p>
            )}
            {!inDesktop && canNotify() && typeof Notification !== 'undefined' && Notification.permission === 'denied' && (
              <p className="reminders__fine">This browser blocks Marumado's notifications: reminders ring only while the page is open.</p>
            )}
          </section>
        </div>
      )}
      <DueCards due={due} snooze={presets[0]} onDone={done} onSnooze={snooze} />
    </div>
  )
}
