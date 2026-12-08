import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { api } from '../lib/api'
import { TIME_ZONE, useHub } from '../lib/hub'
import { Secret, useStreaming } from '../lib/streaming'
import { toast } from '../lib/toast'
import { usePoll } from '../lib/usePoll'
import { SheetHead } from './sheetHead'
import './rhythm.css'

/* Rhythm: your day at the PC, minute by minute (backend core/rhythm.py), sensed by the desktop app. */

type State = 'active' | 'idle' | 'locked'
type Minute = { t: number; state: State; app: string; category: string; project: number | null; call: string; music: string; track: string; artist: string; edit: number | null }
type EditKind = 'remove' | 'add' | 'relabel'
type Edit = { id: number; kind: EditKind; start: number; end: number; label: string; category: string; project: number | null; call: string }
type Focus = { start: number; end: number; minutes: number; project: number | null }
type Figures = {
  states: Record<string, number>
  apps: Record<string, number>
  categories: Record<string, number>
  projects: Record<string, number>
  calls: Record<string, number>
  first: number | null
  last: number | null
  late: boolean
  focus: Focus[]
  agents: { waiting_away: number; waiting_here: number; working_away: number }
  /** Minutes by source (Spotify, YouTube…) and by artist; the day's top tracks (none once kept by the hour). */
  music: Record<string, number>
  artists: Record<string, number>
  tracks: { title: string; artist: string; source: string; minutes: number }[]
}
type DayData = {
  day: string
  today: string
  cutoff: number
  kept: 'minutes' | 'hours'
  start: number
  end: number
  minutes: Minute[]
  agents?: [number, number, number][]
  edits: Edit[]
  figures: Figures
}
type Settings = {
  enabled: boolean
  music: boolean
  late_hour: number
  break_minutes: number
  idle_minutes: number
  categories: string[]
  labels: string[]
  last_sample: number | null
}
type When = 'app' | 'title' | 'mic' | 'call title'
type Rule = { when: When; pattern: string; category?: string; project?: number; call?: string }
type WeekDay = { day: string; hours: number[]; calls: number; first: number | null; last: number | null; late: boolean }

const MIN = 60_000
const TZ = encodeURIComponent(TIME_ZONE)
const CATEGORY_WORDS: Record<string, string> = {
  code: 'Code',
  chat: 'Chat',
  meeting: 'Meeting',
  browsing: 'Browsing',
  games: 'Games',
  media: 'Media',
  other: 'Other',
}
const WHENS: [When, string][] = [
  ['app', 'App in front'],
  ['title', 'Window title'],
  ['mic', 'Holds the mic'],
  ['call title', 'Browser call, title'],
]

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const hm = (minutes: number) => (minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`)
const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0)
const here = (m: Minute) => m.state === 'active' || !!m.call
const shiftDay = (day: string, by: number) => {
  const d = new Date(`${day}T12:00:00`)
  d.setDate(d.getDate() + by)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

function useSettings() {
  return usePoll<Settings>('rhythm/settings', 5 * 60_000)
}

/** Projects by id, for names. */
function useProjectNames(): Map<number, string> {
  const { projects } = useHub()
  return useMemo(() => new Map((projects ?? []).map((p) => [p.id, p.name])), [projects])
}

// ---------------------------------------------------------------- the page

type Tab = '' | 'weeks' | 'rules'
const TABS: [Tab, string][] = [
  ['', 'Day'],
  ['weeks', 'Weeks'],
  ['rules', 'Rules and settings'],
]

export function RhythmSheet({ sub }: { sub?: string }) {
  const tab: Tab = TABS.some(([id]) => id === sub) ? (sub as Tab) : ''
  const settings = useSettings()
  const s = settings.data
  if (!s) return <div className="sheet__empty">{settings.error ? `Couldn't read rhythm: ${settings.error.message}` : 'Reading your rhythm…'}</div>
  return (
    <div className="sheet mod-rhythm rhythm">
      <SheetHead id="rhythm" />
      {!s.enabled ? (
        <TurnOn onDone={settings.refresh} />
      ) : (
        <>
          <nav className="seg seg--tabs mod-rhythm" aria-label="Rhythm">
            {TABS.map(([id, label]) => (
              <a key={id} className="seg__btn" href={id ? `#/m/rhythm/${id}` : '#/m/rhythm'} aria-current={id === tab ? 'page' : undefined}>
                {label}
              </a>
            ))}
          </nav>
          {s.last_sample === null && (
            <p className="notice">
              Nothing sensed yet. The desktop app records your rhythm on Linux with X11, once it is connected to this Marumado; Wayland hides the
              window in front, so it records nothing there.
            </p>
          )}
          {tab === '' && <DayView settings={s} />}
          {tab === 'weeks' && <WeeksView />}
          {tab === 'rules' && <RulesView settings={s} onSaved={settings.refresh} />}
        </>
      )}
    </div>
  )
}

function TurnOn({ onDone }: { onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const on = async () => {
    setBusy(true)
    try {
      await api('rhythm/settings', { method: 'PUT', json: { enabled: true } })
      await onDone()
    } catch (e) {
      toast({ text: `Couldn't turn it on: ${message(e)}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rhythm__off">
      <p className="sheet__lede">
        Rhythm records when you are at the PC and what you do there, minute by minute: active, idle or locked, the app in front, its project, and the
        calls you are in (Discord, Teams, Meet). It sits beside your agents, so you see when they waited on you.
      </p>
      <ul className="rhythm__terms">
        <li>The desktop app senses it, on Linux with X11, and sends it only to this Marumado.</li>
        <li>Window titles are used to name a call or a project, then dropped: they are never stored.</li>
        <li>You can remove, add or relabel any span of the last 30 days. Older days are kept by the hour.</li>
        <li>What you listen to (Spotify, YouTube…) is recorded only if you turn it on in its settings.</li>
        <li>Anyone who can log in to this Marumado can see it.</li>
      </ul>
      <button className="btn" type="button" disabled={busy} onClick={on}>
        Turn on rhythm
      </button>
    </div>
  )
}

// ---------------------------------------------------------------- a day

function DayView({ settings }: { settings: Settings }) {
  const [day, setDay] = useState<string | null>(null)
  const poll = usePoll<DayData>(`rhythm/day?tz=${TZ}${day ? `&date=${day}` : ''}`, 60_000)
  const d = poll.data
  const names = useProjectNames()
  const [sel, setSel] = useState<[number, number] | null>(null)
  const pick = (next: string | null) => {
    setDay(next)
    setSel(null)
  }

  if (!d) return <div className="sheet__empty">{poll.error ? `Couldn't read the day: ${poll.error.message}` : 'Reading the day…'}</div>
  const f = d.figures
  const present = sum(f.categories)
  const calls = sum(f.calls)
  const listening = sum(f.music ?? {})
  const focus = f.focus.reduce((a, b) => a + b.minutes, 0)
  const isToday = d.day === d.today
  const editable = d.kept === 'minutes'

  return (
    <>
      <div className="rhythm__daybar">
        <button className="btn btn--quiet" type="button" onClick={() => pick(shiftDay(d.day, -1))} aria-label="The day before">
          ←
        </button>
        <label className="rhythm__date">
          <span className="sr-only">Day</span>
          <input type="date" value={d.day} max={d.today} onChange={(e) => e.target.value && pick(e.target.value)} />
        </label>
        <button className="btn btn--quiet" type="button" disabled={isToday} onClick={() => pick(shiftDay(d.day, 1) >= d.today ? null : shiftDay(d.day, 1))} aria-label="The day after">
          →
        </button>
        {!isToday && (
          <button className="btn btn--quiet" type="button" onClick={() => pick(null)}>
            Today
          </button>
        )}
      </div>

      <dl className="rhythm__figures">
        <div>
          <dt>At the PC</dt>
          <dd>{hm(present)}</dd>
        </div>
        <div>
          <dt>Day</dt>
          <dd>
            {f.first ? `${clock(f.first)} – ${clock(f.last!)}` : '—'}
            {f.late && <span className="rhythm__late"> late</span>}
          </dd>
        </div>
        <div>
          <dt>Calls</dt>
          <dd>{calls ? hm(calls) : '—'}</dd>
        </div>
        {(settings.music || listening > 0) && (
          <div>
            <dt>Listening</dt>
            <dd>{listening ? hm(listening) : '—'}</dd>
          </div>
        )}
        <div>
          <dt>Focus</dt>
          <dd>{focus ? `${hm(focus)} · ${f.focus.length} block${f.focus.length > 1 ? 's' : ''}` : '—'}</dd>
        </div>
        <div>
          <dt>Agents waited on you</dt>
          <dd title="Minutes when an agent needed you or had finished its turn: while you were away, and while you were at the PC">
            {f.agents.waiting_away || f.agents.waiting_here ? `${hm(f.agents.waiting_away)} away · ${hm(f.agents.waiting_here)} here` : '—'}
          </dd>
        </div>
        <div>
          <dt>Agents worked while you were away</dt>
          <dd>{f.agents.working_away ? hm(f.agents.working_away) : '—'}</dd>
        </div>
      </dl>

      {editable ? (
        <>
          <Timeline d={d} sel={sel} onSelect={setSel} />
          <EditBar d={d} sel={sel} setSel={setSel} settings={settings} names={names} onDone={poll.refresh} />
        </>
      ) : (
        <p className="notice">This day is older than 30 days: it is kept by the hour, so there is no timeline to show or edit.</p>
      )}

      <div className="rhythm__cols">
        <Breakdown title="Categories" rows={Object.entries(f.categories).map(([k, n]) => [CATEGORY_WORDS[k] ?? k, n, `rh-cat--${k}`])} />
        <Breakdown title="Apps" rows={Object.entries(f.apps).map(([k, n]) => [k, n])} secret />
        <Breakdown title="Projects" rows={Object.entries(f.projects).map(([k, n]) => [names.get(Number(k)) ?? `Project ${k}`, n])} secret />
        <Breakdown title="Calls" rows={Object.entries(f.calls).map(([k, n]) => [k, n])} />
        <Breakdown title="Listening" rows={Object.entries(f.music ?? {}).map(([k, n]) => [k, n, 'rh-music'])} />
        <Breakdown title="Artists" rows={Object.entries(f.artists ?? {}).map(([k, n]) => [k, n, 'rh-music'])} secret />
      </div>

      {(f.tracks ?? []).length > 0 && (
        <section className="rhythm__section">
          <h3 className="rhythm__h">What you listened to</h3>
          <ul className="list">
            {f.tracks.slice(0, 10).map((t) => (
              <li className="row" key={`${t.source}|${t.artist}|${t.title}`}>
                <span className="row__main">
                  <Secret>{t.title}</Secret>
                  <span className="row__sub">
                    <Secret>{t.artist || 'unknown artist'}</Secret> · {t.source}
                  </span>
                </span>
                <span className="row__meta">{hm(t.minutes)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {f.focus.length > 0 && (
        <section className="rhythm__section">
          <h3 className="rhythm__h">Focus blocks</h3>
          <ul className="list">
            {f.focus.map((b) => (
              <li className="row" key={b.start}>
                <span className="row__main">
                  {clock(b.start)} – {clock(b.end)}
                  <span className="row__sub">
                    <Secret>{b.project !== null ? (names.get(b.project) ?? 'a project') : 'code'}</Secret>
                  </span>
                </span>
                <span className="row__meta">{hm(b.minutes)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {d.edits.length > 0 && <EditList edits={d.edits} names={names} onDone={poll.refresh} />}
    </>
  )
}

function Breakdown({ title, rows, secret }: { title: string; rows: [string, number, string?][]; secret?: boolean }) {
  if (!rows.length) return null
  const top = Math.max(...rows.map((r) => r[1]))
  return (
    <section className="rhythm__section">
      <h3 className="rhythm__h">{title}</h3>
      <ul className="rhythm__bars">
        {rows.slice(0, 8).map(([label, n, cls]) => (
          <li key={label}>
            <span className="rhythm__barname">{secret ? <Secret>{label}</Secret> : label}</span>
            <span className="rhythm__bar">
              <i className={cls} style={{ width: `${(n / top) * 100}%` }} />
            </span>
            <span className="rhythm__barval">{hm(n)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

// ---------------------------------------------------------------- the timeline

// Geometry, in the SVG's own units: a slot per minute.
const H_PRESENT = 26
const Y_CALL = 30
const Y_MUSIC = 35
const Y_AGENTS = 40
const H_ALL = 45

/** The day on ruled paper, a slot per minute: present minutes stand full height in their category's colour, idle
    ones low and pale, locked ones as a thin rule; calls under them, then what played, then the agents (working,
    waiting on you).
    Drag across it to pick a span to edit. */
function Timeline({ d, sel, onSelect }: { d: DayData; sel: [number, number] | null; onSelect: (s: [number, number] | null) => void }) {
  const slots = Math.max(1, Math.round((d.end - d.start) / MIN))
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<number | null>(null)
  const { on: streaming } = useStreaming()
  const now = Date.now()

  const at = (clientX: number) => {
    const r = box.current!.getBoundingClientRect()
    const i = Math.floor(((clientX - r.left) / r.width) * slots)
    return d.start + Math.max(0, Math.min(slots - 1, i)) * MIN
  }
  const down = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    box.current!.setPointerCapture(e.pointerId)
    drag.current = at(e.clientX)
    onSelect([drag.current, drag.current + MIN])
  }
  const move = (e: ReactPointerEvent) => {
    if (drag.current === null) return
    const t = at(e.clientX)
    onSelect([Math.min(drag.current, t), Math.max(drag.current, t) + MIN])
  }
  const up = () => {
    drag.current = null
  }

  // Hour rules at each local hour.
  const hours: number[] = []
  const first = new Date(d.start)
  first.setMinutes(0, 0, 0)
  for (let t = first.getTime() + 3_600_000; t < d.end; t += 3_600_000) hours.push(t)
  const x = (t: number) => (t - d.start) / MIN
  const edited = new Set(d.minutes.filter((m) => m.edit !== null).map((m) => m.t))

  return (
    <div className="rh-timeline">
      <div
        ref={box}
        className="rh-timeline__paper"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        role="img"
        aria-label={`The day minute by minute, from ${clock(d.start)} to ${clock(d.end)}. Drag across it to pick a span to edit.`}
      >
        <svg viewBox={`0 0 ${slots} ${H_ALL}`} preserveAspectRatio="none" shapeRendering="crispEdges">
          {hours.map((t) => (
            <path key={t} className="rh-rule" d={`M${x(t)} 0V${H_ALL}`} />
          ))}
          {d.minutes.map((m) => {
            const i = x(m.t)
            if (m.state === 'locked') return <rect key={m.t} className="rh-locked" x={i} y={H_PRESENT - 1.5} width={1} height={1.5} />
            if (m.state === 'idle' && !m.call) return <rect key={m.t} className="rh-idle" x={i} y={H_PRESENT - 7} width={1} height={7} />
            return <rect key={m.t} className={`rh-cat--${m.category || 'other'}`} x={i} y={0} width={1} height={H_PRESENT} />
          })}
          {d.minutes
            .filter((m) => m.call)
            .map((m) => (
              <rect key={`c${m.t}`} className="rh-call" x={x(m.t)} y={Y_CALL - 2} width={1} height={4} />
            ))}
          {d.minutes
            .filter((m) => m.music)
            .map((m) => (
              <rect key={`m${m.t}`} className="rh-music" x={x(m.t)} y={Y_MUSIC - 1.5} width={1} height={3} />
            ))}
          {(d.agents ?? []).map(([t, working, waiting]) => (
            <rect key={`a${t}`} className={waiting ? 'rh-waiting' : working ? 'rh-working' : 'rh-none'} x={x(t)} y={Y_AGENTS - 2} width={1} height={4} />
          ))}
          {[...edited].map((t) => (
            <rect key={`e${t}`} className="rh-edited" x={x(t)} y={H_ALL - 1.2} width={1} height={1.2} />
          ))}
          {now > d.start && now < d.end && <path className="rh-now" d={`M${x(now)} 0V${H_ALL}`} />}
          {sel && <rect className="rh-sel" x={x(sel[0])} y={0} width={(sel[1] - sel[0]) / MIN} height={H_ALL} />}
        </svg>
      </div>
      <div className="rh-timeline__hours" aria-hidden="true">
        {hours
          .filter((t) => new Date(t).getHours() % 3 === 0)
          .map((t) => (
            <span key={t} style={{ left: `${(x(t) / slots) * 100}%` }}>
              {new Date(t).getHours()}h
            </span>
          ))}
      </div>
      <div className="rh-legend">
        {Object.entries(CATEGORY_WORDS).map(([k, w]) => (
          <span key={k}>
            <i className={`rh-key rh-cat--${k}`} />
            {w}
          </span>
        ))}
        <span>
          <i className="rh-key rh-idle" />
          Idle
        </span>
        <span>
          <i className="rh-key rh-call" />
          In a call
        </span>
        {d.minutes.some((m) => m.music) && (
          <span>
            <i className="rh-key rh-music" />
            Listening
          </span>
        )}
        <span>
          <i className="rh-key rh-working" />
          Agents working
        </span>
        <span>
          <i className="rh-key rh-waiting" />
          Agents waiting on you
        </span>
        <span>
          <i className="rh-key rh-edited" />
          Edited
        </span>
      </div>
      {streaming && <p className="rh-timeline__note">Streaming: app and project names are hidden.</p>}
    </div>
  )
}

// ---------------------------------------------------------------- editing

/** "HH:MM" on the page's day, as epoch ms: a time before the day's start is the next morning (a late night). */
function timeOn(d: DayData, value: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value)
  if (!m) return null
  const t = new Date(`${d.day}T${m[1]}:${m[2]}:00`).getTime()
  return t < d.start - MIN ? t + 86_400_000 : t
}

const hhmm = (ms: number) => {
  const t = new Date(ms)
  return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
}

function EditBar({
  d,
  sel,
  setSel,
  settings,
  names,
  onDone,
}: {
  d: DayData
  sel: [number, number] | null
  setSel: (s: [number, number] | null) => void
  settings: Settings
  names: Map<number, string>
  onDone: () => Promise<void>
}) {
  const [kind, setKind] = useState<EditKind>('relabel')
  const [label, setLabel] = useState('')
  const [category, setCategory] = useState('')
  const [project, setProject] = useState('')
  const [call, setCall] = useState('')
  const [busy, setBusy] = useState(false)
  const [from, to] = sel ?? [null, null]

  const setTime = (which: 0 | 1, value: string) => {
    const t = timeOn(d, value)
    if (t === null) return
    const a = which === 0 ? t : (from ?? t - 30 * MIN)
    const b = which === 1 ? t : (to ?? t + 30 * MIN)
    setSel([Math.min(a, b), Math.max(a, b)])
  }

  const save = async () => {
    if (!sel) return
    setBusy(true)
    try {
      const made = await api<Edit>('rhythm/edits', {
        method: 'POST',
        json: { kind, start: sel[0], end: sel[1], label, category, project: project ? Number(project) : null, call },
      })
      const what = kind === 'remove' ? 'Removed' : kind === 'add' ? `Added ${label}` : 'Relabelled'
      toast({
        text: `${what}, ${clock(sel[0])} – ${clock(sel[1])}`,
        undo: () => api(`rhythm/edits/${made.id}`, { method: 'DELETE' }).then(onDone),
      })
      setSel(null)
      setLabel('')
      await onDone()
    } catch (e) {
      toast({ text: `Couldn't save it: ${message(e)}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const ready = sel && (kind === 'remove' || (kind === 'add' && label.trim()) || (kind === 'relabel' && (label.trim() || category || project || call)))
  return (
    <form
      className="rh-edit"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div className="seg seg--mod mod-rhythm" role="group" aria-label="What to do with the span">
        {(
          [
            ['relabel', 'Relabel'],
            ['add', 'Add activity'],
            ['remove', 'Remove'],
          ] as [EditKind, string][]
        ).map(([k, w]) => (
          <button key={k} type="button" className="seg__btn" aria-pressed={kind === k} onClick={() => setKind(k)}>
            {w}
          </button>
        ))}
      </div>
      <label className="rh-edit__field">
        From
        <input type="time" value={from !== null ? hhmm(from) : ''} onChange={(e) => setTime(0, e.target.value)} />
      </label>
      <label className="rh-edit__field">
        To
        <input type="time" value={to !== null ? hhmm(to) : ''} onChange={(e) => setTime(1, e.target.value)} />
      </label>
      {kind !== 'remove' && (
        <>
          <label className="rh-edit__field">
            {kind === 'add' ? 'Activity' : 'Name'}
            <input
              list="rhythm-labels"
              value={label}
              maxLength={80}
              placeholder={kind === 'add' ? 'Gym, meeting in person…' : 'keep'}
              onChange={(e) => setLabel(e.target.value)}
            />
            <datalist id="rhythm-labels">
              {settings.labels.map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
          </label>
          <label className="rh-edit__field">
            Category
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">{kind === 'add' ? 'Other' : 'keep'}</option>
              {settings.categories.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_WORDS[c] ?? c}
                </option>
              ))}
            </select>
          </label>
          <label className="rh-edit__field">
            Project
            <select value={project} onChange={(e) => setProject(e.target.value)}>
              <option value="">{kind === 'add' ? 'none' : 'keep'}</option>
              {[...names].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="rh-edit__field">
            Call
            <input value={call} maxLength={40} placeholder={kind === 'add' ? 'none' : 'keep (none to clear)'} onChange={(e) => setCall(e.target.value)} />
          </label>
        </>
      )}
      <button className="btn" type="submit" disabled={!ready || busy}>
        {kind === 'remove' ? 'Remove the span' : kind === 'add' ? 'Add it' : 'Relabel the span'}
      </button>
      {sel && (
        <button className="btn btn--quiet" type="button" onClick={() => setSel(null)}>
          Clear
        </button>
      )}
      {!sel && <p className="rh-edit__hint">Drag across the timeline, or type the times, to pick a span.</p>}
    </form>
  )
}

function EditList({ edits, names, onDone }: { edits: Edit[]; names: Map<number, string>; onDone: () => Promise<void> }) {
  const drop = async (e: Edit) => {
    try {
      await api(`rhythm/edits/${e.id}`, { method: 'DELETE' })
      toast({ text: `Edit taken back, ${clock(e.start)} – ${clock(e.end)}` })
      await onDone()
    } catch (err) {
      toast({ text: `Couldn't take it back: ${message(err)}`, tone: 'error' })
    }
  }
  const words = (e: Edit) =>
    [e.label, e.category && (CATEGORY_WORDS[e.category] ?? e.category), e.project !== null && names.get(e.project), e.call && `call: ${e.call}`]
      .filter(Boolean)
      .join(' · ')
  return (
    <section className="rhythm__section">
      <h3 className="rhythm__h">Your edits</h3>
      <ul className="list">
        {edits.map((e) => (
          <li className="row" key={e.id}>
            <span className="row__main">
              {e.kind === 'remove' ? 'Removed' : e.kind === 'add' ? 'Added' : 'Relabelled'} {clock(e.start)} – {clock(e.end)}
              {e.kind !== 'remove' && (
                <span className="row__sub">
                  <Secret>{words(e)}</Secret>
                </span>
              )}
            </span>
            <button className="btn btn--quiet" type="button" onClick={() => void drop(e)}>
              Take back
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

// ---------------------------------------------------------------- weeks

function WeeksView() {
  const [weeks, setWeeks] = useState(8)
  const { data, error } = usePoll<{ days: WeekDay[] }>(`rhythm/weeks?weeks=${weeks}&tz=${TZ}`, 10 * 60_000)
  if (!data) return <div className="sheet__empty">{error ? `Couldn't read the weeks: ${error.message}` : 'Reading the weeks…'}</div>
  const days = [...data.days].reverse()
  return (
    <>
      <div className="seg" role="group" aria-label="How far back">
        {[4, 8, 26, 52].map((n) => (
          <button key={n} type="button" className="seg__btn" aria-pressed={weeks === n} onClick={() => setWeeks(n)}>
            {n} weeks
          </button>
        ))}
      </div>
      <div className="rh-heat" role="table" aria-label="Minutes at the PC in each hour of each day">
        <div className="rh-heat__row rh-heat__row--head" role="row">
          <span role="columnheader">Day</span>
          <span className="rh-heat__cells" role="presentation">
            {Array.from({ length: 24 }, (_, h) => (
              <span key={h} role="columnheader">
                {h % 3 === 0 ? h : ''}
              </span>
            ))}
          </span>
          <span role="columnheader">From – to</span>
        </div>
        {days.map((d) => (
          <div className={`rh-heat__row${new Date(`${d.day}T12:00:00`).getDay() === 1 ? ' is-monday' : ''}`} role="row" key={d.day}>
            <span role="rowheader">{new Date(`${d.day}T12:00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}</span>
            <span className="rh-heat__cells" role="presentation">
              {d.hours.map((n, h) => (
                <span key={h} role="cell" title={`${h}h: ${n} min`} style={{ ['--v' as string]: Math.min(1, n / 60) }} />
              ))}
            </span>
            <span role="cell" className="rh-heat__bounds">
              {d.first ? `${clock(d.first)} – ${clock(d.last!)}` : ''}
              {d.late && <span className="rhythm__late"> late</span>}
            </span>
          </div>
        ))}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- rules and settings

function RulesView({ settings, onSaved }: { settings: Settings; onSaved: () => Promise<void> }) {
  const { data, refresh } = usePoll<{ rules: Rule[]; categories: string[] }>('rhythm/rules', 10 * 60_000)
  if (!data) return <div className="sheet__empty">Reading the rules…</div>
  return (
    <>
      <RulesEditor initial={data.rules} categories={data.categories} refresh={refresh} />
      <SettingsForm settings={settings} onSaved={onSaved} />
    </>
  )
}

function RulesEditor({ initial, categories, refresh }: { initial: Rule[]; categories: string[]; refresh: () => Promise<void> }) {
  const today = usePoll<DayData>(`rhythm/day?tz=${TZ}`, 5 * 60_000).data
  const names = useProjectNames()
  const [rules, setRules] = useState<Rule[]>(initial)
  const [busy, setBusy] = useState(false)

  const put = async (next: Rule[] | null) => {
    setBusy(true)
    try {
      const saved = await api<{ rules: Rule[] }>('rhythm/rules', { method: 'PUT', json: { rules: next } })
      setRules(saved.rules)
      await refresh()
      toast({ text: next === null ? 'Rules back to the defaults' : 'Rules saved' })
    } catch (e) {
      toast({ text: `Couldn't save the rules: ${message(e)}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const change = (i: number, r: Partial<Rule>) => setRules(rules.map((x, j) => (j === i ? { ...x, ...r } : x)))
  const clean = (r: Rule): Rule => ({
    when: r.when,
    pattern: r.pattern,
    ...(r.category ? { category: r.category } : {}),
    ...(r.project ? { project: r.project } : {}),
    ...(r.call ? { call: r.call } : {}),
  })

  // What the rules (as edited) make of today's apps: app rules only, since titles aren't kept.
  const preview = Object.keys(today?.figures.apps ?? {}).map((app) => {
    const hit = rules.find((r) => r.when === 'app' && r.category && r.pattern.split('|').some((p) => p.trim() && app.toLowerCase().includes(p.trim().toLowerCase())))
    return [app, hit?.category ?? 'other'] as const
  })

  return (
    <>
      <section className="rhythm__section">
        <h3 className="rhythm__h">Rules</h3>
        <p className="sheet__lede">
          The first rule that matches names the category, the project or the call. Patterns are plain text, any case; separate alternatives with |.
          Projects are also found without rules: a terminal in a project's folder, or its folder or name in the window title.
        </p>
        <div className="rh-rules">
          {rules.map((r, i) => (
            <div className="rh-rule" key={i}>
              <select aria-label="Applies to" value={r.when} onChange={(e) => change(i, { when: e.target.value as When })}>
                {WHENS.map(([w, word]) => (
                  <option key={w} value={w}>
                    {word}
                  </option>
                ))}
              </select>
              <input aria-label="Pattern" value={r.pattern} maxLength={200} onChange={(e) => change(i, { pattern: e.target.value })} />
              <select aria-label="Category" value={r.category ?? ''} onChange={(e) => change(i, { category: e.target.value || undefined })}>
                <option value="">no category</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_WORDS[c] ?? c}
                  </option>
                ))}
              </select>
              <select aria-label="Project" value={r.project ?? ''} onChange={(e) => change(i, { project: e.target.value ? Number(e.target.value) : undefined })}>
                <option value="">no project</option>
                {[...names].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
              <input aria-label="Call" placeholder="call" value={r.call ?? ''} maxLength={40} onChange={(e) => change(i, { call: e.target.value || undefined })} />
              <button className="btn btn--quiet" type="button" aria-label="Remove this rule" onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                ×
              </button>
            </div>
          ))}
        </div>
        <div className="rh-actions">
          <button className="btn btn--quiet" type="button" onClick={() => setRules([...rules, { when: 'app', pattern: '', category: 'other' }])}>
            Add a rule
          </button>
          <button className="btn" type="button" disabled={busy} onClick={() => void put(rules.map(clean))}>
            Save the rules
          </button>
          <button className="btn btn--quiet" type="button" disabled={busy} onClick={() => void put(null)}>
            Back to the defaults
          </button>
        </div>
        {preview.length > 0 && (
          <>
            <h4 className="rhythm__h">Today's apps, by these rules</h4>
            <ul className="rh-preview">
              {preview.map(([app, cat]) => (
                <li key={app}>
                  <i className={`rh-key rh-cat--${cat}`} />
                  <Secret>{app}</Secret> → {CATEGORY_WORDS[cat] ?? cat}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  )
}

function SettingsForm({ settings, onSaved }: { settings: Settings; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState({ late_hour: settings.late_hour, break_minutes: settings.break_minutes, idle_minutes: settings.idle_minutes })
  const [busy, setBusy] = useState(false)
  const save = async (extra: Partial<Settings> = {}) => {
    setBusy(true)
    try {
      await api('rhythm/settings', { method: 'PUT', json: { ...form, ...extra } })
      await onSaved()
      toast({ text: extra.enabled === false ? 'Rhythm is off: nothing new is recorded' : 'Settings saved' })
    } catch (e) {
      toast({ text: `Couldn't save: ${message(e)}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const num = (k: keyof typeof form, lo: number, hi: number) => (
    <input type="number" min={lo} max={hi} value={form[k]} onChange={(e) => setForm({ ...form, [k]: Math.max(lo, Math.min(hi, Number(e.target.value) || 0)) })} />
  )
  return (
    <section className="rhythm__section">
      <h3 className="rhythm__h">Settings</h3>
      <div className="rh-settings">
        <label className="rh-edit__field">
          Idle after (minutes with no input)
          {num('idle_minutes', 1, 60)}
        </label>
        <label className="rh-edit__field">
          Break nudge after (minutes; 0: never)
          {num('break_minutes', 0, 600)}
        </label>
        <label className="rh-edit__field">
          A day is late past (hour)
          {num('late_hour', 0, 23)}
        </label>
      </div>
      <MusicSetting settings={settings} onSaved={onSaved} />
      <div className="rh-actions">
        <button className="btn" type="button" disabled={busy} onClick={() => void save()}>
          Save the settings
        </button>
        <button className="btn btn--quiet" type="button" disabled={busy} onClick={() => void save({ enabled: false })}>
          Turn rhythm off
        </button>
      </div>
      <p className="rh-edit__hint">Turned off, nothing new is recorded; what was recorded stays.</p>
    </section>
  )
}

/** What you listen to: kept only while this is on (the track, its artist, and where it played: Spotify, YouTube…),
    and forgotten all at once on demand. */
function MusicSetting({ settings, onSaved }: { settings: Settings; onSaved: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const turn = async (music: boolean) => {
    setBusy(true)
    try {
      await api('rhythm/settings', { method: 'PUT', json: { music } })
      await onSaved()
      toast({ text: music ? 'What you listen to is recorded from now on' : 'What you listen to is no longer recorded' })
    } catch (e) {
      toast({ text: `Couldn't save: ${message(e)}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const forget = async () => {
    setBusy(true)
    try {
      await api('rhythm/music', { method: 'DELETE' })
      await onSaved()
      toast({ text: 'Forgot everything you listened to' })
    } catch (e) {
      toast({ text: `Couldn't forget it: ${message(e)}`, tone: 'error' })
    } finally {
      setBusy(false)
      setAsking(false)
    }
  }
  return (
    <div className="rh-music-setting">
      <label className="field field--check">
        <input type="checkbox" checked={settings.music} disabled={busy} onChange={(e) => void turn(e.target.checked)} />
        Record what you listen to
      </label>
      <p className="rh-edit__hint">
        The track or video, its artist or channel, and where it played (Spotify, YouTube, another player), from what the player tells the desktop. Only
        while it plays. Kept by the minute for 30 days, then only the sources and artists, by the hour. Hidden in streaming mode.
      </p>
      {asking ? (
        <div className="rh-actions">
          <button className="btn" type="button" disabled={busy} onClick={() => void forget()}>
            Forget it all
          </button>
          <button className="btn btn--quiet" type="button" disabled={busy} onClick={() => setAsking(false)}>
            Keep it
          </button>
        </div>
      ) : (
        <div className="rh-actions">
          <button className="btn btn--quiet" type="button" disabled={busy} onClick={() => setAsking(true)}>
            Forget what you listened to…
          </button>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- home

/** On Home, above the agents: your last hour at the PC, on the same axis as theirs. */
export function YouAtThePc() {
  const settings = useSettings().data
  const { data } = usePoll<DayData>(settings?.enabled ? `rhythm/day?tz=${TZ}` : null, 60_000)
  if (!settings?.enabled || !data || data.kept !== 'minutes') return null
  const now = Date.now()
  const from = now - now % MIN - 59 * MIN
  const byT = new Map(data.minutes.map((m) => [m.t, m]))
  const slots = Array.from({ length: 60 }, (_, i) => byT.get(from + i * MIN))
  const present = slots.filter((m) => m && here(m)).length
  const last = slots[59] ?? slots[58]
  const status = last?.call ? `in a ${last.call} call` : last && here(last) ? 'at the PC' : last?.state === 'locked' ? 'locked' : 'away'
  return (
    <section className="mblock mod-rhythm is-open rh-home" aria-label="You at the PC">
      <header className="mblock__head">
        <span className={`mblock__lamp mblock__lamp--${last && here(last) ? 'ok' : 'off'}`} role="img" aria-label={status} />
        <a className="mblock__name" href="#/m/rhythm" title="Open your rhythm">
          You
        </a>
        <span className="mblock__context">at the PC, minute by minute, the last hour</span>
        <span className="mblock__status">
          {status} · {present} of 60 min
        </span>
        <span className="mblock__actions" />
      </header>
      <div className="pulse rh-home__pulse" aria-hidden="true">
        <div className="lane rh-home__lane">
          <span />
          <span className="lane__body">
            <span className="rh-home__who">{present ? `${present} min here` : 'not here'}</span>
            <span className="rh-home__strip">
              <svg viewBox={`0 0 60 ${H_PRESENT}`} preserveAspectRatio="none" shapeRendering="crispEdges">
                {slots.map((m, i) =>
                  !m ? null : m.state === 'locked' ? (
                    <rect key={i} className="rh-locked" x={i + 0.15} y={H_PRESENT - 1.5} width={0.7} height={1.5} />
                  ) : m.state === 'idle' && !m.call ? (
                    <rect key={i} className="rh-idle" x={i + 0.15} y={H_PRESENT - 7} width={0.7} height={7} />
                  ) : (
                    <rect key={i} className={`rh-cat--${m.category || 'other'}`} x={i + 0.15} y={0} width={0.7} height={H_PRESENT} />
                  ),
                )}
              </svg>
            </span>
            <span className="rh-home__turn">{last?.call ? last.call : last && here(last) ? (CATEGORY_WORDS[last.category] ?? '') : ''}</span>
          </span>
        </div>
      </div>
    </section>
  )
}
