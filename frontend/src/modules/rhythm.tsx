import { useEffect, type CSSProperties, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { Icon } from '../components/Icon'
import { api } from '../lib/api'
import { useHub } from '../lib/hub'
import { Secret, useStreaming } from '../lib/streaming'
import { toast } from '../lib/toast'
import { usePoll } from '../lib/usePoll'
import { SheetHead } from './sheetHead'
import { ListeningView } from './rhythmListening'
import { clock, hm, message, TZ, type Settings } from './rhythmUtil'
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
type When = 'app' | 'title' | 'mic' | 'call title'
type Rule = { when: When; pattern: string; category?: string; project?: number; call?: string }
type WeekDay = { day: string; hours: number[]; calls: number; first: number | null; last: number | null; late: boolean }

const MIN = 60_000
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

const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0)
const here = (m: Minute) => m.state === 'active' || !!m.call
const shiftDay = (day: string, by: number) => {
  const d = new Date(`${day}T12:00:00`)
  d.setDate(d.getDate() + by)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function useSettings() {
  return usePoll<Settings>('rhythm/settings', 5 * 60_000)
}

/** Projects by id, for names. */
function useProjectNames(): Map<number, string> {
  const { projects } = useHub()
  return useMemo(() => new Map((projects ?? []).map((p) => [p.id, p.name])), [projects])
}

// ---------------------------------------------------------------- the page

type Tab = '' | 'weeks' | 'listening' | 'rules'
const TABS: [Tab, string][] = [
  ['', 'Day'],
  ['weeks', 'Weeks'],
  ['listening', 'Listening'],
  ['rules', 'Rules and settings'],
]

export function RhythmSheet({ sub }: { sub?: string }) {
  const [head, rest] = (sub ?? '').split(/\/(.*)/s)
  const tab: Tab = TABS.some(([id]) => id === head) ? (head as Tab) : ''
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
          {tab === 'listening' && <ListeningView settings={s} sub={rest ?? ''} onSaved={settings.refresh} />}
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
          <Timeline key={d.day} d={d} sel={sel} onSelect={setSel} names={names} settings={settings} onDone={poll.refresh} />
        </>
      ) : (
        <p className="notice">This day is older than 30 days: it is kept by the hour, so there is no timeline to show or edit.</p>
      )}

      <Mix title="Doing" rows={Object.entries(f.categories).map(([k, n]) => [CATEGORY_WORDS[k] ?? k, n, `rh-cat--${k}`])} />

      <div className="rhythm__cols">
        <Breakdown title="Apps" rows={Object.entries(f.apps).map(([k, n]) => [k, n])} secret />
        <Breakdown title="Projects" rows={Object.entries(f.projects).map(([k, n]) => [names.get(Number(k)) ?? `Project ${k}`, n])} secret />
        <Breakdown title="Calls" rows={Object.entries(f.calls).map(([k, n]) => [k, n, 'rh-call'])} />
      </div>

      <Mix title="Listening" rows={Object.entries(f.music ?? {}).map(([k, n]) => [k, n, 'rh-music'])} ramp />

      <div className="rhythm__cols">
        <Breakdown title="Artists" rows={Object.entries(f.artists ?? {}).map(([k, n]) => [k, n, 'rh-music'])} secret />
      {(f.tracks ?? []).length > 0 && (
        <section className="rhythm__section">
          <header className="rhythm__sechead">
            <h3 className="rhythm__h">What you listened to</h3>
            <a className="rhythm__more" href="#/m/rhythm/listening">
              All you listened to →
            </a>
          </header>
          <ul className="list">
            {f.tracks.slice(0, 5).map((t) => (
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
      </div>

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

type Row = [string, number, string?]

const pct = (n: number, total: number) => {
  const p = (n / total) * 100
  return p >= 1 ? `${Math.round(p)}%` : '<1%'
}
const byMinutes = (rows: Row[]) => rows.filter((r) => r[1] > 0).sort((a, b) => b[1] - a[1])

/** A ranking read from the top: the leader at reading size with its share, the next few as rows with a meter of their share,
 * and the rest folded into one line, so the total always adds up. */
export function Breakdown({ title, rows, secret, show = 6 }: { title: string; rows: Row[]; secret?: boolean; show?: number }) {
  const sorted = byMinutes(rows)
  if (!sorted.length) return null
  const total = sorted.reduce((a, r) => a + r[1], 0)
  const name = (label: string) => (secret ? <Secret>{label}</Secret> : label)
  const [[lead, leadN, leadCls], ...after] = sorted
  const shown = after.slice(0, show - 1)
  const folded = after.slice(show - 1)
  const foldedN = folded.reduce((a, r) => a + r[1], 0)
  return (
    <section className="rhythm__section rh-rank">
      <h3 className="rhythm__h">{title}</h3>
      <div className="rh-rank__lead">
        <span className="rh-rank__leadname">{name(lead)}</span>
        <span className="rh-rank__leadval">
          {hm(leadN)}
          {sorted.length > 1 && <span className="rh-rank__share">{pct(leadN, total)}</span>}
        </span>
        <span className="rh-rank__meter rh-rank__meter--lead" aria-hidden="true">
          <i className={leadCls} style={{ width: `${(leadN / total) * 100}%` }} />
        </span>
      </div>
      {(shown.length > 0 || folded.length > 0) && (
        <ol className="rh-rank__rows">
          {shown.map(([label, n, cls]) => (
            <li key={label}>
              <span className="rh-rank__name">{name(label)}</span>
              <span className="rh-rank__val">{hm(n)}</span>
              <span className="rh-rank__share">{pct(n, total)}</span>
              <span className="rh-rank__meter" aria-hidden="true">
                <i className={cls} style={{ width: `${(n / total) * 100}%` }} />
              </span>
            </li>
          ))}
          {folded.length > 0 && (
            <li className="rh-rank__folded">
              <span className="rh-rank__name">
                {folded.length} more
              </span>
              <span className="rh-rank__val">{hm(foldedN)}</span>
              <span className="rh-rank__share">{pct(foldedN, total)}</span>
            </li>
          )}
        </ol>
      )}
    </section>
  )
}

/** The whole as one groove split by its parts, largest first, with the key under it. Parts take their own class's colour
 * (categories), or with `ramp`, one colour from solid to pale (where music played). */
export function Mix({ title, rows, secret, ramp }: { title: string; rows: Row[]; secret?: boolean; ramp?: boolean }) {
  const sorted = byMinutes(rows)
  if (!sorted.length) return null
  const total = sorted.reduce((a, r) => a + r[1], 0)
  const tone = (i: number) => (ramp ? ({ '--tone': `${Math.max(100 - i * 22, 25)}%` } as CSSProperties) : undefined)
  return (
    <section className="rhythm__section rh-mix">
      <h3 className="rhythm__h">{title}</h3>
      <div className="rh-mix__groove" aria-hidden="true">
        {sorted.map(([label, n, cls], i) => (
          <i key={label} className={`${cls ?? ''}${ramp ? ' rh-mix__ramp' : ''}`} style={{ flexGrow: n, ...tone(i) }} title={`${label}: ${hm(n)}`} />
        ))}
      </div>
      <ul className="rh-mix__key">
        {sorted.map(([label, n, cls], i) => (
          <li key={label}>
            <span className={`rh-mix__swatch ${cls ?? ''}${ramp ? ' rh-mix__ramp' : ''}`} style={tone(i)} />
            <span className="rh-mix__name">{secret ? <Secret>{label}</Secret> : label}</span>
            <span className="rh-mix__val">{hm(n)}</span>
            <span className="rh-rank__share">{pct(n, total)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

// ---------------------------------------------------------------- the timeline

/** A run of consecutive minutes that read the same: [a, b) in ms, and its first item. */
type Run<T> = { a: number; b: number; m: T }
type AgentMinute = { t: number; working: number; waiting: number }
type View = [number, number]

/** Home's strip, in its SVG's own units: a slot per minute, present minutes this tall. */
const H_PRESENT = 26
/** The narrowest window the timeline zooms to. */
const SPAN_MIN = 20 * MIN
/** Tick steps, in minutes: the first that leaves room for its label. */
const STEPS = [5, 10, 15, 30, 60, 120, 180, 360]
const ZOOMS: [number | null, string][] = [
  [null, 'Day'],
  [4 * 60, '4 h'],
  [60, '1 h'],
]

// Geometry, in pixels.
const LANE_YOU = 56
const LANE = 12
const LANE_GAP = 6
const AXIS = 22
const PAD = 6

function runs<T extends { t: number }>(items: T[], key: (m: T) => string | null): Run<T>[] {
  const out: Run<T>[] = []
  let cur: Run<T> | null = null
  let k: string | null = null
  for (const m of items) {
    const mk = key(m)
    if (mk === null) {
      cur = null
      continue
    }
    if (cur && mk === k && m.t === cur.b) cur.b += MIN
    else {
      cur = { a: m.t, b: m.t + MIN, m }
      k = mk
      out.push(cur)
    }
  }
  return out
}

const runAt = <T,>(rs: Run<T>[], t: number) => rs.find((r) => r.a <= t && t < r.b) ?? null
const presence = (m: Minute) => (m.state === 'locked' ? 'locked' : m.state === 'idle' && !m.call ? 'idle' : `here|${m.category}|${m.app}|${m.project}|${m.call}`)
const stateWord = (m: Minute) => (m.state === 'locked' ? 'Locked or asleep' : m.state === 'idle' && !m.call ? 'Idle' : (CATEGORY_WORDS[m.category] ?? (m.category || 'Other')))
const stateClass = (m: Minute) => (m.state === 'locked' ? 'rh-locked' : m.state === 'idle' && !m.call ? 'rh-idle' : `rh-cat--${m.category || 'other'}`)
const span = (a: number, b: number) => `${clock(a)} – ${clock(b)}`
const minutes = (a: number, b: number) => Math.round((b - a) / MIN)

/** The day's minutes, merged into runs per lane. */
function useLanes(d: DayData) {
  return useMemo(() => {
    const ms = [...d.minutes].sort((p, q) => p.t - q.t)
    const agents: AgentMinute[] = (d.agents ?? []).map(([t, working, waiting]) => ({ t, working, waiting }))
    return {
      ms,
      you: runs(ms, presence),
      calls: runs(ms, (m) => m.call || null),
      music: runs(ms, (m) => (m.music ? `${m.music}|${m.track}|${m.artist}` : null)),
      agents: runs(agents, (a) => (a.waiting ? `w${a.waiting}|${a.working}` : a.working ? `k${a.working}` : null)),
      edits: runs(ms, (m) => (m.edit !== null ? String(m.edit) : null)),
    }
  }, [d])
}

/** The element's width in pixels, kept up to date. */
function useWidth<E extends HTMLElement>(): [RefObject<E | null>, number] {
  const ref = useRef<E>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)))
    ro.observe(el)
    setW(Math.round(el.getBoundingClientRect().width))
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

/** Ticks at round local times across [a, b], at a step that leaves `px` between them. */
function ticks(a: number, b: number, width: number, px = 72): { t: number; major: boolean }[] {
  const perMin = width / ((b - a) / MIN)
  const step = STEPS.find((s) => s * perMin >= px) ?? STEPS[STEPS.length - 1]
  const t = new Date(a)
  t.setSeconds(0, 0)
  const from = t.getHours() * 60 + t.getMinutes()
  t.setHours(0, Math.ceil(from / step) * step, 0, 0)
  const out: { t: number; major: boolean }[] = []
  for (let x = t.getTime(); x <= b; x += step * MIN) out.push({ t: x, major: new Date(x).getMinutes() === 0 })
  return out
}

/** The day on ruled paper, lane by lane: you (present minutes full height in their category's colour, idle ones low
    and pale, locked ones as a thin rule), your calls, what played, the agents (working, waiting on you), your edits.
    Click a block to pick it, drag to pick a span; Ctrl + scroll (or pinch) zooms, Shift + scroll pans, as do the
    keys and the overview under it. */
function Timeline({
  d,
  sel,
  onSelect,
  names,
  settings,
  onDone,
}: {
  d: DayData
  sel: [number, number] | null
  onSelect: (s: [number, number] | null) => void
  names: Map<number, string>
  settings: Settings
  onDone: () => Promise<void>
}) {
  const lanes = useLanes(d)
  const [paper, w] = useWidth<HTMLDivElement>()
  const { on: streaming } = useStreaming()
  const now = Date.now()
  // Today ends a little past now, not at midnight: the empty evening would take half the paper.
  const end = d.day === d.today ? Math.min(d.end, Math.max(lanes.ms.at(-1)?.t ?? d.start, now) + 30 * MIN) : d.end
  const full: View = [d.start, end]

  // The window shown; null follows the whole day (and today's growing end).
  const [zoom, setZoom] = useState<View | null>(null)
  const fullRef = useRef(full)
  fullRef.current = full
  const fit = (a: number, b: number): View | null => {
    const [s, e] = fullRef.current
    const len = Math.max(SPAN_MIN, b - a)
    if (len >= e - s) return null
    const na = Math.min(Math.max(a, s), e - len)
    return [na, na + len]
  }
  const view: View = zoom ?? full
  const [v0, v1] = view
  const len = v1 - v0
  const zoomBy = (factor: number, at = 0.5) =>
    setZoom((z) => {
      const [a, b] = z ?? fullRef.current
      const anchor = a + at * (b - a)
      const nl = (b - a) * factor
      return fit(anchor - at * nl, anchor + (1 - at) * nl)
    })
  const panBy = (dt: number) =>
    setZoom((z) => {
      if (!z) return z
      return fit(z[0] + dt, z[1] + dt)
    })
  const zoomTo = (mins: number | null) => {
    if (mins === null) return setZoom(null)
    const c = sel ? (sel[0] + sel[1]) / 2 : (v0 + v1) / 2
    setZoom(fit(c - (mins * MIN) / 2, c + (mins * MIN) / 2))
  }
  const zoomOn = (a: number, b: number) => {
    const pad = Math.max(5 * MIN, (b - a) * 0.15)
    setZoom(fit(a - pad, b + pad))
  }

  // Lanes, top to bottom: the ones with nothing in them all day are left out (but never yours or the agents').
  const rows = [
    { id: 'you', label: 'You', h: LANE_YOU },
    { id: 'calls', label: 'Calls', h: LANE, show: lanes.calls.length > 0 },
    { id: 'music', label: 'Listening', h: LANE, show: lanes.music.length > 0 },
    { id: 'agents', label: 'Agents', h: LANE },
    { id: 'edits', label: 'Edits', h: 6, show: lanes.edits.length > 0 },
  ].filter((r) => r.show !== false)
  const y: Record<string, number> = {}
  let top = PAD
  for (const r of rows) {
    y[r.id] = top
    top += r.h + LANE_GAP
  }
  const bottom = top - LANE_GAP + PAD
  const H = bottom + AXIS

  const x = (t: number) => ((t - v0) / len) * w
  const tAt = (clientX: number) => {
    const r = paper.current!.getBoundingClientRect()
    const t = v0 + ((clientX - r.left) / r.width) * len
    return Math.max(d.start, Math.min(end - MIN, Math.floor(t / MIN) * MIN))
  }
  const visible = <T,>(rs: Run<T>[]) => rs.filter((r) => r.b > v0 && r.a < v1)
  const rect = (a: number, b: number) => {
    const x0 = Math.max(0, x(a))
    const x1 = Math.min(w, x(b))
    return { x: x0, width: Math.max(1, x1 - x0) }
  }

  // Pointer: a click picks the block under it, a drag picks a span; a drag on the hour axis (or with the middle
  // button) moves the window.
  const [hover, setHover] = useState<number | null>(null)
  const gesture = useRef<{ x0: number; t0: number; kind: 'pick' | 'pan'; moved: boolean; view: View } | null>(null)
  const down = (e: ReactPointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return
    const r = paper.current!.getBoundingClientRect()
    const onAxis = e.clientY - r.top > bottom
    paper.current!.setPointerCapture(e.pointerId)
    gesture.current = { x0: e.clientX, t0: tAt(e.clientX), kind: e.button === 1 || (onAxis && zoom) ? 'pan' : 'pick', moved: false, view }
    if (e.button === 1) e.preventDefault()
  }
  const move = (e: ReactPointerEvent) => {
    const g = gesture.current
    if (!g) {
      if (e.pointerType === 'mouse') setHover(tAt(e.clientX))
      return
    }
    if (!g.moved && Math.abs(e.clientX - g.x0) < 4) return
    g.moved = true
    setHover(null)
    if (g.kind === 'pan') {
      const dt = ((g.x0 - e.clientX) / w) * (g.view[1] - g.view[0])
      setZoom(fit(g.view[0] + dt, g.view[1] + dt))
    } else {
      const t = tAt(e.clientX)
      onSelect([Math.min(g.t0, t), Math.max(g.t0, t) + MIN])
    }
  }
  const up = (e: ReactPointerEvent) => {
    const g = gesture.current
    gesture.current = null
    if (!g || g.moved || g.kind === 'pan') return
    const t = g.t0
    const r = runAt(lanes.you, t)
    let pick: [number, number]
    if (r) pick = [r.a, r.b]
    else {
      // Not recorded here: the whole gap, so an activity away from the PC can be added in one go.
      const before = lanes.you.filter((q) => q.b <= t).pop()
      const after = lanes.you.find((q) => q.a > t)
      pick = [before ? before.b : d.start, after ? after.a : Math.min(end, Math.ceil(now / MIN) * MIN)]
    }
    onSelect(sel && sel[0] === pick[0] && sel[1] === pick[1] ? null : pick)
    if (e.pointerType === 'mouse') setHover(t)
  }

  // Ctrl + wheel (a trackpad's pinch) zooms at the pointer; Shift + wheel or a sideways swipe pans. A plain wheel
  // still scrolls the page.
  const wheel = useRef<(e: WheelEvent) => void>(() => {})
  wheel.current = (e: WheelEvent) => {
    const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY)
    if (!(e.ctrlKey || e.metaKey) && !e.shiftKey && !sideways) return
    e.preventDefault()
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1
    const r = paper.current!.getBoundingClientRect()
    if (e.ctrlKey || e.metaKey) zoomBy(Math.exp(e.deltaY * unit * 0.004), (e.clientX - r.left) / r.width)
    else panBy((((sideways ? e.deltaX : e.deltaY) * unit) / w) * len)
  }
  useEffect(() => {
    const el = paper.current
    if (!el) return
    const on = (e: WheelEvent) => wheel.current(e)
    el.addEventListener('wheel', on, { passive: false })
    return () => el.removeEventListener('wheel', on)
  }, [paper])

  const key = (e: ReactKeyboardEvent) => {
    const k = e.key
    if (k === 'ArrowLeft' || k === 'ArrowRight') panBy((k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? len : len / 4))
    else if (k === '+' || k === '=') zoomBy(0.5)
    else if (k === '-' || k === '_') zoomBy(2)
    else if (k === '0') setZoom(null)
    else if (k === 'Escape' && sel) onSelect(null)
    else return
    e.preventDefault()
  }

  const marks = w ? ticks(v0, v1, w) : []
  const hot = hover !== null ? runAt(lanes.you, hover) : null
  const tipAt = hover !== null ? x(hover + MIN / 2) : 0
  const zoomed = zoom !== null
  const pressed = (mins: number | null) => (mins === null ? !zoomed : zoomed && Math.abs(len - mins * MIN) < MIN)

  return (
    <div className="rh-timeline">
      <div className="rh-tl__bar">
        <p className="rh-tl__range">
          <span>{span(v0, v1)}</span>
          <span className="rh-tl__len">{hm(minutes(v0, v1))}</span>
        </p>
        <div className="rh-tl__zoom">
          <div className="seg" role="group" aria-label="Zoom">
            {ZOOMS.map(([mins, label]) => (
              <button key={label} type="button" className="seg__btn" aria-pressed={pressed(mins)} onClick={() => zoomTo(mins)}>
                {label}
              </button>
            ))}
          </div>
          <button type="button" className="tool" onClick={() => zoomBy(2)} disabled={!zoomed} title="Zoom out (−)">
            <Icon name="minus" size={18} />
            <span className="sr-only">Zoom out</span>
          </button>
          <button type="button" className="tool" onClick={() => zoomBy(0.5)} disabled={len <= SPAN_MIN} title="Zoom in (+)">
            <Icon name="plus" size={18} />
            <span className="sr-only">Zoom in</span>
          </button>
        </div>
      </div>

      <div className="rh-tl__body">
        <div className="rh-tl__labels" aria-hidden="true" style={{ height: H }}>
          {rows.map((r) => (
            <span key={r.id} style={{ top: y[r.id], height: r.h }}>
              {r.label}
            </span>
          ))}
        </div>
        <div
          ref={paper}
          className={`rh-tl__paper${zoomed ? ' is-zoomed' : ''}`}
          style={{ height: H }}
          tabIndex={0}
          role="group"
          aria-label={`The day minute by minute, showing ${span(v0, v1)}. Click a block or drag across to pick a span; arrow keys move, plus and minus zoom, 0 shows the whole day.`}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => (gesture.current = null)}
          onPointerLeave={() => setHover(null)}
          onKeyDown={key}
        >
          {w > 0 && (
            <svg width={w} height={H} shapeRendering="crispEdges">
              {marks.map((m) => (
                <path key={m.t} className={m.major ? 'rh-rule' : 'rh-rule rh-rule--minor'} d={`M${Math.round(x(m.t)) + 0.5} 0V${bottom}`} />
              ))}
              <path className="rh-axis" d={`M0 ${bottom + 0.5}H${w}`} />

              {visible(lanes.you).map((r) => {
                const at = rect(r.a, r.b)
                const cls = stateClass(r.m)
                const h = r.m.state === 'locked' ? 3 : cls === 'rh-idle' ? 16 : LANE_YOU
                return <rect key={r.a} className={cls} {...at} y={y.you + LANE_YOU - h} height={h} />
              })}
              {y.calls !== undefined && visible(lanes.calls).map((r) => <rect key={r.a} className="rh-call" {...rect(r.a, r.b)} y={y.calls} height={LANE} />)}
              {y.music !== undefined && visible(lanes.music).map((r) => <rect key={r.a} className="rh-music" {...rect(r.a, r.b)} y={y.music} height={LANE} />)}
              {visible(lanes.agents).map((r) => (
                <rect key={r.a} className={r.m.waiting ? 'rh-waiting' : 'rh-working'} {...rect(r.a, r.b)} y={y.agents} height={LANE} />
              ))}
              {y.edits !== undefined && visible(lanes.edits).map((r) => <rect key={r.a} className="rh-edited" {...rect(r.a, r.b)} y={y.edits} height={6} />)}

              {now > v0 && now < v1 && <path className="rh-now" d={`M${Math.round(x(now)) + 0.5} 0V${bottom}`} />}
              {sel && sel[1] > v0 && sel[0] < v1 && <rect className="rh-sel" {...rect(sel[0], sel[1])} y={0.5} height={bottom - 1} />}
              {hot && <rect className="rh-hot" {...rect(hot.a, hot.b)} y={y.you + 0.5} height={LANE_YOU - 1} />}
              {hover !== null && <path className="rh-hover" d={`M${Math.round(tipAt) + 0.5} 0V${bottom}`} />}

              {marks.map((m) => (
                <text key={m.t} className="rh-tick" x={x(m.t)} y={bottom + 15} textAnchor="middle">
                  {clock(m.t)}
                </text>
              ))}
            </svg>
          )}
          {hover !== null && <Tip d={d} t={hover} lanes={lanes} names={names} x={tipAt} w={w} />}
        </div>
      </div>

      {zoomed && w > 0 && <Overview d={d} end={end} lanes={lanes} view={view} w={w} onMove={(a) => setZoom(fit(a, a + len))} />}

      <div className="rh-tl__foot">
      <div className="rh-legend">
        {Object.entries(CATEGORY_WORDS).map(([k, word]) => (
          <span key={k}>
            <i className={`rh-key rh-cat--${k}`} />
            {word}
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
        {lanes.music.length > 0 && (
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
      </div>
      <p className="rh-tl__hint">
        {navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches
          ? 'Zoom with the keys above'
          : 'Ctrl + scroll to zoom, Shift + scroll to move; on the focused timeline, ← → move and + − zoom'}
        {zoomed ? ', or drag the overview.' : '.'}
        {streaming && ' Streaming: app and project names are hidden.'}
      </p>
      </div>

      <SpanPanel
        d={d}
        sel={sel}
        lanes={lanes}
        names={names}
        settings={settings}
        onSelect={onSelect}
        onZoom={() => sel && zoomOn(sel[0], sel[1])}
        onDone={onDone}
      />
    </div>
  )
}

type Lanes = ReturnType<typeof useLanes>

/** What the minute under the pointer was. */
function Tip({ d, t, lanes, names, x, w }: { d: DayData; t: number; lanes: Lanes; names: Map<number, string>; x: number; w: number }) {
  const you = runAt(lanes.you, t)
  const m = lanes.ms.find((q) => q.t === t)
  const ag = (d.agents ?? []).find(([at]) => at === t)
  const music = m?.music ? runAt(lanes.music, t) : null
  const call = m?.call ? runAt(lanes.calls, t) : null
  const side = x < w * 0.3 ? 'start' : x > w * 0.7 ? 'end' : 'mid'
  return (
    <div className={`rh-tip rh-tip--${side}`} style={{ left: x }} aria-hidden="true">
      <p className="rh-tip__time">{clock(t)}</p>
      {you && m ? (
        <>
          <p className="rh-tip__what">
            <i className={`rh-key ${stateClass(m)}`} />
            {stateWord(m)}
            <span className="rh-tip__len">
              {span(you.a, you.b)} · {hm(minutes(you.a, you.b))}
            </span>
          </p>
          {(m.app || m.project !== null) && (
            <p className="rh-tip__sub">
              <Secret>{[m.app, m.project !== null && (names.get(m.project) ?? `Project ${m.project}`)].filter(Boolean).join(' · ')}</Secret>
            </p>
          )}
          {m.edit !== null && <p className="rh-tip__sub">Edited by you</p>}
        </>
      ) : (
        <p className="rh-tip__what">Not recorded</p>
      )}
      {call && (
        <p className="rh-tip__line">
          <i className="rh-key rh-call" />
          In a call on {m!.call} · {hm(minutes(call.a, call.b))}
        </p>
      )}
      {music && (
        <p className="rh-tip__line">
          <i className="rh-key rh-music" />
          <Secret>{[m!.track, m!.artist].filter(Boolean).join(' — ') || m!.music}</Secret>
        </p>
      )}
      {ag && (ag[1] > 0 || ag[2] > 0) && (
        <p className="rh-tip__line">
          <i className={`rh-key ${ag[2] ? 'rh-waiting' : 'rh-working'}`} />
          {[ag[1] && `${ag[1]} agent${ag[1] > 1 ? 's' : ''} working`, ag[2] && `${ag[2]} waiting on you`].filter(Boolean).join(' · ')}
        </p>
      )}
    </div>
  )
}

/** The whole day in a strip under a zoomed timeline, the window shown on it: drag it, or click to move it there. */
function Overview({ d, end, lanes, view, w, onMove }: { d: DayData; end: number; lanes: Lanes; view: View; w: number; onMove: (a: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const grab = useRef<number | null>(null)
  const len = end - d.start
  const x = (t: number) => ((t - d.start) / len) * w
  const tAt = (clientX: number) => d.start + ((clientX - box.current!.getBoundingClientRect().left) / w) * len
  const width = view[1] - view[0]
  const down = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    box.current!.setPointerCapture(e.pointerId)
    const t = tAt(e.clientX)
    grab.current = t >= view[0] && t <= view[1] ? t - view[0] : width / 2
    onMove(t - grab.current)
  }
  const move = (e: ReactPointerEvent) => {
    if (grab.current !== null) onMove(tAt(e.clientX) - grab.current)
  }
  const H = 22
  return (
    <div
      ref={box}
      className="rh-tl__overview"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={() => (grab.current = null)}
      onPointerCancel={() => (grab.current = null)}
      aria-hidden="true"
    >
      <svg width={w} height={H} shapeRendering="crispEdges">
        {lanes.you
          .filter((r) => r.m.state !== 'locked')
          .map((r) => {
            const idle = r.m.state === 'idle' && !r.m.call
            return (
              <rect key={r.a} className={stateClass(r.m)} x={x(r.a)} width={Math.max(1, x(r.b) - x(r.a))} y={idle ? H - 6 : 3} height={idle ? 3 : H - 6} />
            )
          })}
        <rect className="rh-window" x={x(view[0]) + 0.5} y={0.5} width={Math.max(4, x(view[1]) - x(view[0]) - 1)} height={H - 1} rx={4} />
      </svg>
    </div>
  )
}

const largest = (r: Map<string, number>, n = 6) => [...r].sort((a, b) => b[1] - a[1]).slice(0, n)
const add = (r: Map<string, number>, k: string, by = 1) => r.set(k, (r.get(k) ?? 0) + by)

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

/** From and To, typed: the other end follows so the span stays a span. */
function SpanTimes({ d, sel, onSelect }: { d: DayData; sel: [number, number] | null; onSelect: (s: [number, number] | null) => void }) {
  const [from, to] = sel ?? [null, null]
  const set = (which: 0 | 1, value: string) => {
    const t = timeOn(d, value)
    if (t === null) return
    const a = which === 0 ? t : (from ?? t - 30 * MIN)
    const b = which === 1 ? t : (to ?? t + 30 * MIN)
    if (a !== b) onSelect([Math.min(a, b), Math.max(a, b)])
  }
  return (
    <div className="rh-times">
      <label>
        <span className="sr-only">From</span>
        <input type="time" value={from !== null ? hhmm(from) : ''} onChange={(e) => set(0, e.target.value)} aria-label="From" />
      </label>
      <span aria-hidden="true">–</span>
      <label>
        <span className="sr-only">To</span>
        <input type="time" value={to !== null ? hhmm(to) : ''} onChange={(e) => set(1, e.target.value)} aria-label="To" />
      </label>
    </div>
  )
}

/** The picked span: what it holds (how much of it you were here, doing what, with whom, to what), then how to change
    it. With nothing picked, how to pick one. */
function SpanPanel({
  d,
  sel,
  lanes,
  names,
  settings,
  onSelect,
  onZoom,
  onDone,
}: {
  d: DayData
  sel: [number, number] | null
  lanes: Lanes
  names: Map<number, string>
  settings: Settings
  onSelect: (s: [number, number] | null) => void
  onZoom: () => void
  onDone: () => Promise<void>
}) {
  if (!sel)
    return (
      <section className="rh-span rh-span--empty" aria-label="Pick a span">
        <p>
          <strong>Pick a span to see what's in it</strong>, then relabel it, remove it, or add an activity the PC missed. Click a block on the timeline,
          drag across it, or type the times.
        </p>
        <SpanTimes d={d} sel={sel} onSelect={onSelect} />
      </section>
    )

  const [a, b] = sel
  const inside = lanes.ms.filter((m) => m.t >= a && m.t < b)
  const total = minutes(a, b)
  const cats = new Map<string, number>()
  const apps = new Map<string, number>()
  const projects = new Map<string, number>()
  const calls = new Map<string, number>()
  const tracks = new Map<string, number>()
  let present = 0
  let idle = 0
  let locked = 0
  for (const m of inside) {
    if (m.call) add(calls, m.call)
    if (m.music) add(tracks, [m.track, m.artist].filter(Boolean).join(' — ') || m.music)
    if (m.state === 'locked') locked++
    else if (m.state === 'idle' && !m.call) idle++
    else {
      present++
      add(cats, m.category || 'other')
      if (m.app) add(apps, m.app)
      if (m.project !== null) add(projects, names.get(m.project) ?? `Project ${m.project}`)
    }
  }
  let waiting = 0
  let working = 0
  for (const [t, wk, wt] of d.agents ?? []) {
    if (t < a || t >= b) continue
    if (wt) waiting++
    else if (wk) working++
  }
  const missing = total - inside.length
  const edits = d.edits.filter((e) => e.start < b && e.end > a).length
  const figures = (
    [
      ['At the PC', present, true],
      ['Idle', idle],
      ['Locked', locked],
      ['Not recorded', missing],
      ['Agents waited on you', waiting],
      ['Agents worked', working],
    ] as [string, number, boolean?][]
  ).filter(([, n, always]) => always || n > 0)

  return (
    <section className="rh-span" aria-label="The picked span">
      <header className="rh-span__head">
        <SpanTimes d={d} sel={sel} onSelect={onSelect} />
        <span className="rh-span__len">{hm(total)}</span>
        <span className="rh-span__keys">
          <button type="button" className="chip" onClick={onZoom}>
            Zoom to it
          </button>
          <button type="button" className="chip" onClick={() => onSelect(null)}>
            Clear
          </button>
        </span>
      </header>

      <dl className="rh-span__figures">
        {figures.map(([k, n]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{hm(n)}</dd>
          </div>
        ))}
        {edits > 0 && (
          <div>
            <dt>Your edits</dt>
            <dd>{edits}</dd>
          </div>
        )}
      </dl>

      {inside.length > 0 && (
        <div className="rh-span__cols">
          <Mix title="Doing" rows={largest(cats, 99).map(([k, n]) => [CATEGORY_WORDS[k] ?? k, n, `rh-cat--${k}`])} />
          <Breakdown title="Apps" rows={largest(apps, 99).map(([k, n]) => [k, n])} secret />
          <Breakdown title="Projects" rows={largest(projects, 99).map(([k, n]) => [k, n])} secret />
          <Breakdown title="Calls" rows={largest(calls, 99).map(([k, n]) => [k, n, 'rh-call'])} />
          <Breakdown title="Played" rows={largest(tracks, 99).map(([k, n]) => [k, n, 'rh-music'])} secret />
        </div>
      )}

      {d.kept === 'minutes' && <SpanEdit sel={sel} recorded={inside.length > 0} calls={[...calls.keys()]} settings={settings} names={names} onSelect={onSelect} onDone={onDone} />}
    </section>
  )
}

const KINDS: { kind: EditKind; label: string; says: string }[] = [
  { kind: 'relabel', label: 'Relabel', says: 'Say what you were really doing. The minutes stay where they are; only what is set below changes, the rest is kept.' },
  { kind: 'add', label: 'Add an activity', says: 'For time away from the PC or that it missed: the gym, a meeting in person, a call on the phone. It replaces what was recorded in the span.' },
  { kind: 'remove', label: 'Remove', says: 'The span counts nowhere and shows as not recorded.' },
]
const OTHER_CALL = '\u0000other'

/** Relabel, add an activity over, or remove the picked span. Undone from the note that follows, or from Your edits. */
function SpanEdit({
  sel,
  recorded,
  calls,
  settings,
  names,
  onSelect,
  onDone,
}: {
  sel: [number, number]
  recorded: boolean
  calls: string[]
  settings: Settings
  names: Map<number, string>
  onSelect: (s: [number, number] | null) => void
  onDone: () => Promise<void>
}) {
  const [picked, setKind] = useState<EditKind | null>(null)
  // A span with nothing recorded can only take an activity.
  const kind: EditKind = !recorded ? 'add' : (picked ?? 'relabel')
  const [label, setLabel] = useState('')
  const [category, setCategory] = useState('')
  const [project, setProject] = useState('')
  const [callPick, setCallPick] = useState('')
  const [callTyped, setCallTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const call = callPick === OTHER_CALL ? callTyped.trim() : callPick
  const callOptions = [...new Set([...calls, 'Discord', 'Teams', 'Meet', 'Phone'])]
  const relabel = kind === 'relabel'

  const save = async () => {
    setBusy(true)
    try {
      const made = await api<Edit>('rhythm/edits', {
        method: 'POST',
        json: { kind, start: sel[0], end: sel[1], label: label.trim(), category, project: project ? Number(project) : null, call },
      })
      const what = kind === 'remove' ? 'Removed' : kind === 'add' ? `Added ${label.trim()}` : 'Relabelled'
      toast({
        text: `${what}, ${span(sel[0], sel[1])}`,
        undo: () => api(`rhythm/edits/${made.id}`, { method: 'DELETE' }).then(onDone),
      })
      onSelect(null)
      await onDone()
    } catch (e) {
      toast({ text: `Couldn't save it: ${message(e)}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  // What will happen, in a sentence, so the key under it is never a guess.
  const projectName = project ? (names.get(Number(project)) ?? 'a project') : ''
  const changes = [
    label.trim() && `“${label.trim()}”`,
    category && (CATEGORY_WORDS[category] ?? category),
    projectName && `on ${projectName}`,
    call === 'none' ? 'not a call' : call && `a call on ${call}`,
  ].filter(Boolean) as string[]
  const len = hm(minutes(sel[0], sel[1]))
  const ready = kind === 'remove' || (kind === 'add' ? !!label.trim() : changes.length > 0)
  const summary =
    kind === 'remove'
      ? `${len} will count nowhere.`
      : kind === 'add'
        ? label.trim()
          ? `Adds “${label.trim()}”, ${len}, as ${CATEGORY_WORDS[category || 'other'] ?? category}${projectName ? ` on ${projectName}` : ''}${call ? `, a call on ${call}` : ''}.`
          : 'Name the activity to add it.'
        : changes.length
          ? `${len} will read as ${changes.join(', ')}.`
          : 'Set at least one thing to change.'

  return (
    <form
      className="rh-change"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) void save()
      }}
    >
      <div className="rh-change__head">
        <h3 className="rhythm__h">Change this span</h3>
        <div className="seg seg--mod mod-rhythm" role="group" aria-label="What to do with the span">
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              className="seg__btn"
              aria-pressed={kind === k.kind}
              disabled={!recorded && k.kind !== 'add'}
              title={!recorded && k.kind !== 'add' ? 'Nothing was recorded here' : undefined}
              onClick={() => setKind(k.kind)}
            >
              {k.label}
            </button>
          ))}
        </div>
      </div>
      <p className="rh-change__says">{KINDS.find((k) => k.kind === kind)!.says}</p>

      {kind !== 'remove' && (
        <div className="rh-change__fields">
          <label className="rh-field">
            <span>{relabel ? 'Name' : 'Activity'}</span>
            <input
              list="rhythm-labels"
              value={label}
              maxLength={80}
              required={!relabel}
              placeholder={relabel ? 'Keep the app’s name' : 'Gym, meeting in person…'}
              onChange={(e) => setLabel(e.target.value)}
            />
            <datalist id="rhythm-labels">
              {settings.labels.map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
          </label>
          <label className="rh-field">
            <span>Category</span>
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">{relabel ? 'Keep' : 'Other'}</option>
              {settings.categories
                .filter((c) => relabel || c !== 'other')
                .map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_WORDS[c] ?? c}
                  </option>
                ))}
            </select>
          </label>
          <label className="rh-field">
            <span>Project</span>
            <select value={project} onChange={(e) => setProject(e.target.value)}>
              <option value="">{relabel ? 'Keep' : 'None'}</option>
              {[...names]
                .sort((p, q) => p[1].localeCompare(q[1]))
                .map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
            </select>
          </label>
          <label className="rh-field">
            <span>Call</span>
            <select value={callPick} onChange={(e) => setCallPick(e.target.value)}>
              <option value="">{relabel ? 'Keep' : 'Not a call'}</option>
              {relabel && <option value="none">Not a call</option>}
              {callOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
              <option value={OTHER_CALL}>Other…</option>
            </select>
          </label>
          {callPick === OTHER_CALL && (
            <label className="rh-field">
              <span>Call on</span>
              <input value={callTyped} maxLength={40} placeholder="Zoom, Slack…" onChange={(e) => setCallTyped(e.target.value)} autoFocus />
            </label>
          )}
        </div>
      )}

      <footer className="rh-change__foot">
        <p aria-live="polite">{summary}</p>
        <button className="btn" type="submit" disabled={!ready || busy}>
          {kind === 'remove' ? 'Remove the span' : kind === 'add' ? 'Add the activity' : 'Relabel the span'}
        </button>
      </footer>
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
