import { Fragment, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { Secret } from '../lib/streaming'
import { usePoll } from '../lib/usePoll'
import type { DayData, HourSum, Minute, WeekDay } from './rhythm'
import { CATEGORY_WORDS, clock, hm, MIN, pct, span, sum, TZ, type Settings } from './rhythmUtil'

/* Rhythm's day, read four ways, each saying something the others don't: the reading (how much, against your usual day),
   the day clock (when, and what your agents did meanwhile), the chapters (what you did, in words) and the hour card
   (what took which hour). Everything here only reads; picking a span hands it to the minute-by-minute timeline. */

type Span = [number, number]
type Names = Map<number, string>
type Tally = Map<string, number>

/** Away this long or longer ends a sitting. */
const BREAK = 10
/** A sitting with less than this in it is a look-in: part of the time away. */
const LOOK_IN = 5
/** The shortest chapter told, in minutes: the first of these that keeps the day to CHAPTERS. */
const GRAINS = [10, 15, 20, 30, 45, 60]
const CHAPTERS = 14

const here = (m: Minute) => m.state === 'active' || !!m.call
const add = (r: Tally, k: string, by = 1) => r.set(k, (r.get(k) ?? 0) + by)
const ranked = (r: Tally) => [...r].sort((a, b) => b[1] - a[1])
const most = (r: Tally) => ranked(r)[0]?.[0] ?? ''
const sorted = (r: Record<string, number>) => Object.entries(r).sort((a, b) => b[1] - a[1])

// ---------------------------------------------------------------- your usual day

type Usual = { kind: string; present: number; soFar: boolean; first: number | null; hours: number[] }

const median = (ns: number[]) => {
  const s = [...ns].sort((a, b) => a - b)
  const i = s.length >> 1
  return s.length % 2 ? s[i] : Math.round((s[i - 1] + s[i]) / 2)
}
const weekend = (day: string) => [0, 6].includes(new Date(`${day}T12:00:00`).getDay())
const daysApart = (a: string, b: string) => Math.round((new Date(`${b}T12:00:00`).getTime() - new Date(`${a}T12:00:00`).getTime()) / 86_400_000)
const minuteOf = (ms: number) => new Date(ms).getHours() * 60 + new Date(ms).getMinutes()

/** The weekdays (or weekend days) of the four weeks before this one, at the PC half an hour or more: their median, up to
    the same time of day when this one isn't over. Null with fewer than three, which is no habit yet. */
function useUsual(d: DayData): Usual | null {
  const weeks = Math.min(52, Math.ceil(daysApart(d.day, d.today) / 7) + 5)
  const { data } = usePoll<{ days: WeekDay[] }>(`rhythm/weeks?weeks=${weeks}&tz=${TZ}`, 10 * 60_000)
  return useMemo(() => {
    const off = weekend(d.day)
    const days = (data?.days ?? []).filter((w) => {
      const ago = daysApart(w.day, d.day)
      return ago > 0 && ago <= 28 && weekend(w.day) === off && w.hours.reduce((a, b) => a + b, 0) >= 30
    })
    if (days.length < 3) return null
    const now = new Date()
    const soFar = d.day === d.today && daysApart(d.day, `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`) === 0
    const until = (hours: number[]) => hours.reduce((a, n, h) => a + (!soFar || h < now.getHours() ? n : h === now.getHours() ? (n * now.getMinutes()) / 60 : 0), 0)
    const firsts = days.flatMap((w) => (w.first ? [minuteOf(w.first)] : []))
    return {
      kind: off ? 'weekend day' : 'weekday',
      present: Math.round(median(days.map((w) => until(w.hours)))),
      soFar,
      first: firsts.length ? median(firsts) : null,
      hours: Array.from({ length: 24 }, (_, h) => days.reduce((a, w) => a + w.hours[h], 0) / days.length),
    }
  }, [data, d])
}

// ---------------------------------------------------------------- chapters

type Chapter = {
  a: number
  b: number
  /** Minutes at the PC in it; for time away, the minutes of look-ins. */
  minutes: number
  away: boolean
  asleep: boolean
  project: number | null
  category: string
  call: string
  apps: [string, number][]
  artist: string
  focus: number
  waiting: number
  working: number
}
type Piece = { key: string; ms: Minute[] }

const keyOf = (m: Minute) => (m.call ? `c${m.call}` : m.project !== null ? `p${m.project}` : `k${m.category || 'other'}`)
const start = (p: Piece) => p.ms[0].t
const end = (p: Piece) => p.ms[p.ms.length - 1].t + MIN

function join(pieces: Piece[]): Piece[] {
  const out: Piece[] = []
  for (const p of pieces) {
    const last = out[out.length - 1]
    if (last?.key === p.key) last.ms = last.ms.concat(p.ms)
    else out.push({ ...p })
  }
  return out
}

/** A sitting as pieces of one thing each: whatever is shorter than `grain` goes, shortest first, to its longer
    neighbour, so a glance at the browser stays part of the work around it. */
function pieces(sitting: Minute[], grain: number): Piece[] {
  let ps = join(sitting.map((m) => ({ key: keyOf(m), ms: [m] })))
  while (ps.length > 1) {
    let i = 0
    for (let j = 1; j < ps.length; j++) if (ps[j].ms.length < ps[i].ms.length) i = j
    if (ps[i].ms.length >= grain) break
    const left = ps[i - 1]
    const right = ps[i + 1]
    if (left && (!right || left.ms.length >= right.ms.length)) ps.splice(i - 1, 2, { key: left.key, ms: left.ms.concat(ps[i].ms) })
    else ps.splice(i, 2, { key: right.key, ms: ps[i].ms.concat(right.ms) })
    ps = join(ps)
  }
  // Named for what most of it was.
  return join(
    ps.map((p) => {
      const keys: Tally = new Map()
      for (const m of p.ms) add(keys, keyOf(m))
      return { ...p, key: most(keys) }
    }),
  )
}

function sittings(ms: Minute[]): Minute[][] {
  const out: Minute[][] = []
  for (const m of ms) {
    if (!here(m)) continue
    const cur = out[out.length - 1]
    if (cur && m.t - cur[cur.length - 1].t <= BREAK * MIN) cur.push(m)
    else out.push([m])
  }
  return out
}

/** The day told as what you did, one thing after the other, and the breaks between. */
function tell(d: DayData): { chapters: Chapter[]; longest: Span | null } {
  const ms = [...d.minutes].sort((p, q) => p.t - q.t)
  const all = sittings(ms)
  const sat = all.some((s) => s.length >= LOOK_IN) ? all.filter((s) => s.length >= LOOK_IN) : all
  if (!sat.length) return { chapters: [], longest: null }
  let told: Piece[][] = []
  for (const grain of GRAINS) {
    told = sat.map((s) => pieces(s, grain))
    if (told.reduce((a, ps) => a + ps.length, 0) <= CHAPTERS) break
  }
  const agents = (a: number, b: number) => {
    let waiting = 0
    let working = 0
    for (const [t, wk, wt] of d.agents ?? []) {
      if (t < a || t >= b) continue
      if (wt) waiting++
      if (wk) working++
    }
    return { waiting, working }
  }
  const chapters: Chapter[] = []
  let before: number | null = null
  for (const ps of told) {
    const from = start(ps[0])
    if (before !== null) {
      const gap = ms.filter((m) => m.t >= before! && m.t < from)
      chapters.push({
        a: before, b: from, minutes: gap.filter(here).length, away: true, asleep: gap.length < (from - before) / MIN / 2,
        project: null, category: '', call: '', apps: [], artist: '', focus: 0, ...agents(before, from),
      })
    }
    for (const [i, p] of ps.entries()) {
      const a = start(p)
      const b = i + 1 < ps.length ? start(ps[i + 1]) : end(p)
      const apps: Tally = new Map()
      const cats: Tally = new Map()
      const artists: Tally = new Map()
      const projects: Tally = new Map()
      for (const m of p.ms) {
        if (m.app) add(apps, m.app)
        add(cats, m.category || 'other')
        if (m.artist) add(artists, m.artist)
        if (m.project !== null) add(projects, String(m.project))
      }
      const project = p.key[0] === 'p' ? p.key.slice(1) : p.key[0] === 'c' ? most(projects) : ''
      chapters.push({
        a, b, minutes: p.ms.length, away: false, asleep: false,
        project: project ? Number(project) : null,
        category: p.key[0] === 'k' ? p.key.slice(1) : most(cats),
        call: p.key[0] === 'c' ? p.key.slice(1) : '',
        apps: ranked(apps), artist: most(artists),
        focus: d.figures.focus.reduce((n, f) => n + Math.max(0, Math.min(b, f.end) - Math.max(a, f.start)) / MIN, 0),
        ...agents(a, b),
      })
    }
    before = end(ps[ps.length - 1])
  }
  const longest = all.reduce<Minute[]>((x, s) => (x.length && x[x.length - 1].t - x[0].t >= s[s.length - 1].t - s[0].t ? x : s), [])
  return { chapters, longest: [longest[0].t, longest[longest.length - 1].t + MIN] }
}

// ---------------------------------------------------------------- the day

export function DayRead({ d, names, settings, sel, onPick }: { d: DayData; names: Names; settings: Settings; sel: Span | null; onPick: ((s: Span) => void) | null }) {
  const usual = useUsual(d)
  const { chapters, longest } = useMemo(() => tell(d), [d])
  const [hot, setHot] = useState<Span | null>(null)
  if (!sum(d.figures.categories))
    return (
      <p className="rh-nothing">
        {d.day === d.today ? 'You haven’t been at the PC yet today.' : 'You weren’t at the PC that day.'}
        {d.figures.agents.working_away > 0 && ` Your agents worked ${hm(d.figures.agents.working_away)} without you.`}
      </p>
    )
  const card = <HourCard d={d} names={names} music={settings.music} onPick={onPick} />
  return (
    <>
      <Reading d={d} usual={usual} longest={longest} />
      <div className="rh-day">
        <DayClock d={d} usual={usual} names={names} hot={hot ?? sel} onPick={onPick} chapters={chapters} />
        {chapters.length > 0 ? <Story chapters={chapters} names={names} sel={sel} onHot={setHot} onPick={onPick} /> : card}
      </div>
      {chapters.length > 0 && (
        <div className="rh-hours">
          {card}
          <Played d={d} />
        </div>
      )}
    </>
  )
}

/** How much, and whether that is like you. */
function Reading({ d, usual, longest }: { d: DayData; usual: Usual | null; longest: Span | null }) {
  const f = d.figures
  const present = sum(f.categories)
  const calls = sum(f.calls)
  const focus = f.focus.reduce((a, b) => a + b.minutes, 0)
  const waited = f.agents.waiting_away + f.agents.waiting_here
  const more = usual ? present - usual.present : 0
  const later = usual?.first != null && f.first ? minuteOf(f.first) - usual.first : null
  const figs: [string, string, ReactNode][] = []
  if (f.first)
    figs.push([
      'Started',
      clock(f.first),
      later === null ? `last seen ${clock(f.last!)}` : Math.abs(later) < 10 ? 'when you usually do' : `${hm(Math.abs(later))} ${later < 0 ? 'earlier' : 'later'} than usual`,
    ])
  if (f.late && f.last) figs.push(['Ran late', clock(f.last), 'past your late hour'])
  if (longest) figs.push(['Longest sitting', hm((longest[1] - longest[0]) / MIN), span(...longest)])
  if (focus) figs.push(['Focus', hm(focus), `${pct(focus, present)}, in ${f.focus.length} block${f.focus.length > 1 ? 's' : ''}`])
  if (calls) figs.push(['Calls', hm(calls), sorted(f.calls).slice(0, 2).map(([k]) => k).join(', ')])
  if (waited) figs.push(['Agents waited on you', hm(waited), f.agents.waiting_here ? `${hm(f.agents.waiting_here)} of it with you here` : 'all while you were away'])
  if (f.agents.working_away) figs.push(['Agents worked alone', hm(f.agents.working_away), 'while you were away'])
  return (
    <section className="rh-read" aria-label="The day in figures">
      <div>
        <h3 className="rhythm__h">At the PC</h3>
        <p className="rh-ls__value">{hm(present)}</p>
        <p className="rh-ls__context">
          {!usual
            ? f.first && `between ${clock(f.first)} and ${clock(f.last!)}`
            : Math.abs(more) < 10
              ? `like your usual ${usual.kind}${usual.soFar ? ' by this time' : ''}`
              : `${hm(Math.abs(more))} ${more > 0 ? 'more' : 'less'} than your usual ${usual.kind}${usual.soFar ? ' by this time' : ''}`}
        </p>
      </div>
      <dl className="rh-read__figs">
        {figs.map(([k, v, note]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
            <dd className="rh-read__note">{note}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

// ---------------------------------------------------------------- the day clock

const C = 130
const RIM = 111
const YOU: Span = [80, 106]
const AGENTS: Span = [66, 74]
const turn = (t: number) => ((minuteOf(t) / 1440) * 2 - 0.5) * Math.PI
const polar = (angle: number, r: number) => `${(C + r * Math.cos(angle)).toFixed(2)} ${(C + r * Math.sin(angle)).toFixed(2)}`

/** The ring between two radii from a to b (ms), clockwise, midnight at the top. */
function sector(a: number, b: number, [r0, r1]: Span) {
  const s = turn(a)
  const e = s + (Math.min(b - a, 1439 * MIN) / (1440 * MIN)) * 2 * Math.PI
  const big = e - s > Math.PI ? 1 : 0
  return `M${polar(s, r0)}L${polar(s, r1)}A${r1} ${r1} 0 ${big} 1 ${polar(e, r1)}L${polar(e, r0)}A${r0} ${r0} 0 ${big} 0 ${polar(s, r0)}Z`
}

type Arc = { a: number; b: number; cls: string }
function arcs<T>(items: T[], at: (x: T) => number, cls: (x: T) => string | null): Arc[] {
  const out: Arc[] = []
  for (const x of items) {
    const c = cls(x)
    if (!c) continue
    const t = at(x)
    const last = out[out.length - 1]
    if (last && last.cls === c && last.b === t) last.b += MIN
    else out.push({ a: t, b: t + MIN, cls: c })
  }
  return out
}

/** The day round a 24-hour face: what you did on the wide ring, your agents on the one inside it, the hours you are
    usually here on the rim. The middle reads the minute under the pointer; a click picks what is there. */
function DayClock({ d, usual, names, hot, onPick, chapters }: { d: DayData; usual: Usual | null; names: Names; hot: Span | null; onPick: ((s: Span) => void) | null; chapters: Chapter[] }) {
  const face = useRef<SVGSVGElement>(null)
  const [at, setAt] = useState<number | null>(null)
  const f = d.figures
  const present = sum(f.categories)
  const rings = useMemo(() => {
    const ms = [...d.minutes].sort((p, q) => p.t - q.t)
    const you: Arc[] =
      d.kept === 'minutes'
        ? arcs(ms, (m) => m.t, (m) => (here(m) ? `rh-cat--${m.category || 'other'}` : m.state === 'idle' ? 'rh-idle' : null))
        : (d.hours ?? []).flatMap((h) => {
            const n = Math.min(60, sum(h.categories ?? {}))
            return n ? [{ a: h.t, b: h.t + n * MIN, cls: `rh-cat--${sorted(h.categories ?? {})[0][0]}` }] : []
          })
    return {
      you,
      agents: arcs(d.agents ?? [], ([t]) => t, ([, working, waiting]) => (waiting ? 'rh-waiting' : working ? 'rh-working' : null)),
      byT: new Map(ms.map((m) => [m.t, m])),
    }
  }, [d])

  const move = (e: ReactMouseEvent) => {
    const r = face.current!.getBoundingClientRect()
    const x = ((e.clientX - r.left) / r.width) * 2 * C - C
    const y = ((e.clientY - r.top) / r.height) * 2 * C - C
    const far = Math.hypot(x, y)
    if (d.kept !== 'minutes' || far < AGENTS[0] - 4 || far > RIM + 6) return setAt(null)
    const mins = Math.floor((((Math.atan2(y, x) / Math.PI + 0.5) / 2 + 1) % 1) * 1440)
    const t = new Date(`${d.day}T00:00:00`).setMinutes(mins)
    // A late night comes round again: the minute that was recorded, else the one inside the day.
    const next = new Date(`${d.day}T00:00:00`).setMinutes(mins + 1440)
    setAt(rings.byT.has(t) ? t : rings.byT.has(next) || t < d.start ? next : t)
  }
  const chapter = at === null ? undefined : chapters.find((c) => c.a <= at && at < c.b)
  const m = at === null ? undefined : rings.byT.get(at)
  const ag = at === null ? undefined : d.agents?.find(([t]) => t === at)
  const now = Date.now()
  const hour = (h: number) => new Date(`${d.day}T00:00:00`).setHours(h)

  return (
    <section className="rh-clock" aria-label="The day round the clock">
      <div className={`rh-clock__face${onPick && chapter ? ' is-key' : ''}`}>
        <svg
          ref={face}
          viewBox={`0 0 ${2 * C} ${2 * C}`}
          aria-hidden="true"
          onMouseMove={move}
          onMouseLeave={() => setAt(null)}
          onClick={() => chapter && onPick?.([chapter.a, chapter.b])}
        >
          <circle className="rh-clock__bed" cx={C} cy={C} r={(YOU[0] + YOU[1]) / 2} strokeWidth={YOU[1] - YOU[0]} />
          <circle className="rh-clock__bed" cx={C} cy={C} r={(AGENTS[0] + AGENTS[1]) / 2} strokeWidth={AGENTS[1] - AGENTS[0]} />
          {usual?.hours.map((n, h) => n >= 3 && <path key={h} className="rh-clock__usual" style={{ opacity: 0.2 + 0.8 * Math.min(1, n / 60) }} d={sector(hour(h) + 2 * MIN, hour(h) + 58 * MIN, [RIM - 2, RIM + 1])} />)}
          {Array.from({ length: 8 }, (_, i) => {
            const [x, y] = polar(turn(hour(i * 3)), RIM + 10).split(' ')
            return (
              <text key={i} x={x} y={y} className="rh-clock__num" textAnchor="middle" dominantBaseline="central">
                {i * 3}
              </text>
            )
          })}
          {rings.you.map((r) => (
            <path key={r.a} className={r.cls} d={sector(r.a, r.b, r.cls === 'rh-idle' ? [YOU[0], YOU[0] + 6] : YOU)} />
          ))}
          {rings.agents.map((r) => (
            <path key={r.a} className={r.cls} d={sector(r.a, r.b, AGENTS)} />
          ))}
          {hot && <path className="rh-clock__hot" d={sector(hot[0], hot[1], [YOU[0] - 2, YOU[1] + 2])} />}
          {d.day === d.today && now < d.end && <path className="rh-clock__now" d={`M${polar(turn(now), AGENTS[0] - 3)}L${polar(turn(now), YOU[1] + 2)}`} />}
        </svg>
        <div className="rh-clock__mid" aria-hidden="true">
          {at === null ? (
            <>
              <span className="rh-clock__time">{clock(f.first!)}</span>
              <span className="rh-clock__what">to {clock(f.last!)}</span>
            </>
          ) : (
            <>
              <span className="rh-clock__time">{clock(at)}</span>
              <span className="rh-clock__what">
                {!m ? (at > now ? 'still to come' : 'not recorded') : here(m) ? (m.call ? `${m.call} call` : CATEGORY_WORDS[m.category || 'other']) : m.state === 'idle' ? 'idle' : 'locked'}
              </span>
              {m && here(m) && (m.project !== null || m.app) && (
                <span className="rh-clock__sub">
                  <Secret>{m.project !== null ? (names.get(m.project) ?? `Project ${m.project}`) : m.app}</Secret>
                </span>
              )}
              {ag && (ag[2] > 0 || ag[1] > 0) && <span className="rh-clock__sub">{ag[2] ? `${ag[2]} waiting on you` : `${ag[1]} agent${ag[1] > 1 ? 's' : ''} working`}</span>}
            </>
          )}
        </div>
      </div>
      <ul className="rh-clock__key">
        {sorted(f.categories).map(([k, n]) => (
          <li key={k}>
            <i className={`rh-dot rh-cat--${k}`} />
            <span>{CATEGORY_WORDS[k] ?? k}</span>
            <span className="rh-num">{hm(n)}</span>
            <span className="rh-num rh-quiet">{pct(n, present)}</span>
          </li>
        ))}
      </ul>
      <p className="rh-clock__note">
        {rings.agents.length > 0 && (
          <>
            <span>
              Inner ring: agents <i className="rh-dot rh-working" /> working, <i className="rh-dot rh-waiting" /> waiting on you.
            </span>{' '}
          </>
        )}
        {usual && <span>Rim: the hours you’re usually here.</span>}
      </p>
    </section>
  )
}

// ---------------------------------------------------------------- the chapters

function Story({ chapters, names, sel, onHot, onPick }: { chapters: Chapter[]; names: Names; sel: Span | null; onHot: (s: Span | null) => void; onPick: ((s: Span) => void) | null }) {
  const top = Math.max(...chapters.filter((c) => !c.away).map((c) => c.minutes))
  const name = (id: number) => <Secret>{names.get(id) ?? `Project ${id}`}</Secret>
  return (
    <section className="rhythm__section rh-story" aria-label="What you did">
      <h3 className="rhythm__h">What you did</h3>
      <ol>
        {chapters.map((c) => {
          const s: Span = [c.a, c.b]
          const on = sel?.[0] === c.a && sel[1] === c.b
          const agents = [c.waiting > 0 && `waited on you ${hm(c.waiting)}`, c.away && c.working > 0 && `worked ${hm(c.working)}`].filter(Boolean).join(', ')
          return (
            <li key={c.a} className={c.away ? 'is-away' : undefined}>
              <button type="button" aria-pressed={on} disabled={!onPick} onClick={() => onPick?.(s)} onMouseEnter={() => onHot(s)} onMouseLeave={() => onHot(null)} onFocus={() => onHot(s)} onBlur={() => onHot(null)}>
                <span className="rh-story__at">{clock(c.a)}</span>
                <span className="rh-story__mark" aria-hidden="true">
                  <i className={c.away ? undefined : `rh-cat--${c.category}`} style={c.away ? undefined : { '--s': Math.sqrt(c.minutes / top) } as CSSProperties} />
                </span>
                <span className="rh-story__what">
                  <span className="rh-story__name">
                    {c.away ? (
                      c.asleep ? 'Away, PC off or asleep' : 'Away'
                    ) : c.call ? (
                      <>
                        {c.call} call{c.project !== null && <> with {name(c.project)} open</>}
                      </>
                    ) : c.project !== null ? (
                      name(c.project)
                    ) : (
                      (CATEGORY_WORDS[c.category] ?? c.category)
                    )}
                  </span>
                  {!c.away && c.apps.length > 0 && (
                    <span className="rh-story__apps">
                      {c.apps.slice(0, 3).map(([app, n], i) => (
                        <Fragment key={app}>
                          {i > 0 && ', '}
                          <Secret>{app}</Secret> {hm(n)}
                        </Fragment>
                      ))}
                    </span>
                  )}
                  {c.away && c.minutes > 0 && <span className="rh-story__apps">back for {hm(c.minutes)} in between</span>}
                </span>
                <span className="rh-story__notes">
                  {c.focus >= 10 && <span>{c.focus >= ((c.b - c.a) / MIN) * 0.9 ? 'In focus throughout' : `${hm(Math.round(c.focus))} in focus`}</span>}
                  {agents && <span>Agents {agents}</span>}
                  {c.artist && (
                    <span>
                      Listening to <Secret>{c.artist}</Secret>
                    </span>
                  )}
                </span>
                <span className="rh-story__len">{hm(Math.round((c.b - c.a) / MIN))}</span>
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

// ---------------------------------------------------------------- the hour card

type CardRow = { id: string; label: ReactNode; by: Map<number, Tally>; total: number; cls?: string }
type Group = { title: string; rows: CardRow[] }

const hourOf = (t: number) => new Date(t).setMinutes(0, 0, 0)

/** Every minute under its hour: `who` (app:kitty, project:3…) → hour → category → minutes. */
function useHours(d: DayData) {
  return useMemo(() => {
    const who = new Map<string, Map<number, Tally>>()
    const put = (id: string, hour: number, category: string, n = 1) => {
      const by = who.get(id) ?? new Map<number, Tally>()
      const cell = by.get(hour) ?? (new Map() as Tally)
      add(cell, category, n)
      by.set(hour, cell)
      who.set(id, by)
    }
    if (d.kept === 'hours') {
      const each = (h: HourSum, kind: string, r?: Record<string, number>) => Object.entries(r ?? {}).forEach(([k, n]) => put(`${kind}:${k}`, hourOf(h.t), '', n))
      for (const h of d.hours ?? []) {
        const main = sorted(h.categories ?? {})[0]?.[0] ?? 'other'
        if (sum(h.categories ?? {})) put('you', hourOf(h.t), main, sum(h.categories ?? {}))
        each(h, 'project', h.projects)
        each(h, 'app', h.apps)
        each(h, 'call', h.calls)
        each(h, 'artist', h.artists)
      }
    } else {
      for (const m of d.minutes) {
        const hour = hourOf(m.t)
        const category = m.category || 'other'
        if (here(m)) {
          put('you', hour, category)
          put(`app:${m.app || '?'}`, hour, category)
          if (m.project !== null) put(`project:${m.project}`, hour, category)
        }
        if (m.call) put(`call:${m.call}`, hour, '')
        if (m.artist) put(`artist:${m.artist}`, hour, '')
      }
      for (const [t, working, waiting] of d.agents ?? []) {
        if (working) put('agents:working', hourOf(t), '')
        if (waiting) put('agents:waiting', hourOf(t), '')
      }
    }
    const yours = [...(who.get('you')?.keys() ?? [])].sort((a, b) => a - b)
    const cols: number[] = []
    for (let t = yours[0]; t <= yours[yours.length - 1]; t = new Date(t).setHours(new Date(t).getHours() + 1)) cols.push(t)
    return { who, cols }
  }, [d])
}

const count = (cell?: Tally) => (cell ? [...cell.values()].reduce((a, b) => a + b, 0) : 0)

/** What took which hour: a row for each project, app, call and artist, a hole for each hour, filled as far as its
    minutes (by area, a full hour to the edge) in the colour of what it mostly was. */
function HourCard({ d, names, music, onPick }: { d: DayData; names: Names; music: boolean; onPick: ((s: Span) => void) | null }) {
  const { who, cols } = useHours(d)
  const present = sum(d.figures.categories)
  if (!cols.length) return null

  const rows = (kind: string, show: number, label: (k: string) => ReactNode, cls?: string): CardRow[] => {
    const all = [...who]
      .filter(([id]) => id.startsWith(`${kind}:`))
      .map(([id, by]) => ({ id, label: label(id.slice(kind.length + 1)), by, cls, total: cols.reduce((a, h) => a + count(by.get(h)), 0) }))
      .filter((r) => r.total > 0)
      .sort((a, b) => b.total - a.total)
    if (all.length <= show + 1) return all
    const rest = all.slice(show)
    const by = new Map<number, Tally>()
    for (const r of rest)
      for (const [h, cell] of r.by) {
        const into = by.get(h) ?? (new Map() as Tally)
        for (const [k, n] of cell) add(into, k, n)
        by.set(h, into)
      }
    return [...all.slice(0, show), { id: `${kind}+`, label: <span className="rh-quiet">{rest.length} more</span>, by, cls, total: rest.reduce((a, r) => a + r.total, 0) }]
  }
  const groups: Group[] = [
    { title: 'Projects', rows: rows('project', 5, (k) => <Secret>{names.get(Number(k)) ?? `Project ${k}`}</Secret>) },
    { title: 'Apps', rows: rows('app', 5, (k) => <Secret>{k === '?' ? 'unknown' : k}</Secret>) },
    { title: 'Calls', rows: rows('call', 3, (k) => k, 'rh-call') },
    { title: 'Agents, in your hours', rows: rows('agents', 2, (k) => (k === 'waiting' ? 'waiting on you' : 'working')) },
    {
      title: 'Listening',
      rows: music || sum(d.figures.music ?? {}) ? rows('artist', 4, (k) => <Secret>{k}</Secret>, 'rh-music') : [],
    },
  ].filter((g) => g.rows.length)
  const colour = (r: CardRow, cell: Tally) => (r.id === 'agents:waiting' ? 'rh-waiting' : r.id === 'agents:working' ? 'rh-working' : (r.cls ?? (most(cell) ? `rh-cat--${most(cell)}` : 'rh-card__ink')))
  const word = (h: number) => `${clock(h)} to ${clock(h + 60 * MIN)}`
  const line = (r: CardRow) => (
    <tr key={r.id}>
      <th scope="row">{r.label}</th>
      {cols.map((h) => {
        const cell = r.by.get(h)
        const n = Math.min(60, count(cell))
        return (
          <td key={h} title={n ? `${word(h)}: ${hm(n)}` : undefined} onClick={n && onPick ? () => onPick([h, h + 60 * MIN]) : undefined}>
            {n > 0 ? (
              <>
                <i className={colour(r, cell!)} style={{ '--s': Math.sqrt(n / 60) } as CSSProperties} />
                <span className="sr-only">{hm(n)}</span>
              </>
            ) : (
              <i className="rh-card__hole" />
            )}
          </td>
        )
      })}
      <td className="rh-card__total">{hm(r.total)}</td>
      <td className="rh-card__share">{r.id === 'you' || r.id.startsWith('agents') ? '' : pct(r.total, present)}</td>
    </tr>
  )
  return (
    <section className="rhythm__section rh-card">
      <header className="rhythm__sechead">
        <h3 className="rhythm__h">Hour by hour</h3>
        <span className="rh-card__scale" aria-hidden="true">
          {[10, 30, 60].map((n) => (
            <span key={n}>
              <b>
                <i className="rh-card__ink" style={{ '--s': Math.sqrt(n / 60) } as CSSProperties} />
              </b>
              {n} min
            </span>
          ))}
        </span>
      </header>
      <table className={onPick ? 'is-key' : undefined}>
        <thead>
          <tr>
            <td />
            {cols.map((h) => (
              <th key={h} scope="col" data-third={new Date(h).getHours() % 3 === 0 || undefined}>
                {onPick ? (
                  <button type="button" aria-label={`Pick ${word(h)}`} onClick={() => onPick([h, h + 60 * MIN])}>
                    {new Date(h).getHours()}
                  </button>
                ) : (
                  new Date(h).getHours()
                )}
              </th>
            ))}
            <th scope="col" className="rh-card__total">
              <span className="sr-only">Total</span>
            </th>
            <th scope="col" className="rh-card__share">
              <span className="sr-only">Share of your time</span>
            </th>
          </tr>
        </thead>
        <tbody>{line({ id: 'you', label: 'At the PC', by: who.get('you')!, total: present })}</tbody>
        {groups.map((g) => (
          <tbody key={g.title}>
            <tr className="rh-card__group">
              <th scope="colgroup" colSpan={cols.length + 3}>
                {g.title}
              </th>
            </tr>
            {g.rows.map(line)}
          </tbody>
        ))}
      </table>
    </section>
  )
}

/** The tracks most heard, beside the hours they played in. */
function Played({ d }: { d: DayData }) {
  const tracks = (d.figures.tracks ?? []).slice(0, 8)
  if (!tracks.length) return null
  return (
    <section className="rhythm__section rh-played">
      <header className="rhythm__sechead">
        <h3 className="rhythm__h">Most played</h3>
        <a className="rhythm__more" href="#/m/rhythm/listening">
          All you listened to →
        </a>
      </header>
      <ol>
        {tracks.map((t) => (
          <li key={`${t.source}|${t.artist}|${t.title}`}>
            <span className="rh-played__name">
              <Secret>{t.title}</Secret>
            </span>
            <span className="rh-num">{hm(t.minutes)}</span>
            <span className="rh-played__by">
              <Secret>{t.artist || 'unknown artist'}</Secret>, on {t.source}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}
