import { useState, type CSSProperties, type ReactNode } from 'react'
import { dollars, tokens } from '../lib/format'
import { Secret } from '../lib/streaming'
import { usePoll } from '../lib/usePoll'
import { CATEGORY_WORDS, clock, hm, pct, TZ } from './rhythmUtil'

/* Rhythm's Stats tab: what the order of your minutes says over many days (GET rhythm/stats, backend
   core/rhythm_stats.py): focus and what ends it, how often you change app, your agents against you, what they cost while
   you were here or away, music, your habits and your records. Each part is figures on one row, then one drawing. */

type Waits = { n: number; median: number | null; p90: number | null }
type Where = 'here' | 'away'
type Spread = { median: number; spread: number } | null
type Habit = { days: number; start: Spread; end: Spread; present: number | null }
type DayRow = { day: string; present: number; focus: number; agents: number; changes: number }
type RecordRow = { kind: string; day: string; value: number; at: number | null }
type Music = {
  with: number
  without: number
  focus_with: number
  focus_without: number
  changes_with: number
  changes_without: number
  plays: number
  skips: number
  days: number
  /** Plays whose track is still kept (30 days), and how many different tracks they were. */
  named: number
  different: number
  artists: { name: string; minutes: number; focus: number }[]
}
type Stats = {
  start: string
  today: string
  since: string | null
  recorded: number
  present: number
  present_days: number
  days: DayRow[]
  hours: { here: number[]; changes: number[]; focus: number[]; agents: number[] }
  changes: { apps: number; projects: number; stretch: number | null; stretch_long: number | null; moves: { from: string; to: string; times: number; back: number; share: number }[] }
  recovery: Record<'call' | 'chat', Waits & { lost: number }>
  focus: { minutes: number; blocks: number; ends: Record<string, number>; streak: { now: number; best: number } }
  agents: { minutes: number; any: number; away: number; peak: number }
  waits: Record<Where, Waits>
  tasks: Record<`${'blocked' | 'review'}_${Where}`, Waits>
  music: Music | null
  habits: { weekdays: Habit; weekends: Habit; overnight: Spread }
  records: RecordRow[]
}
type Spending = { present: number; tokens: number; cost: number; away_tokens: number; away_cost: number; trouble: string[]; left_out: string[] }

const SPANS: [number, string][] = [
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
  [365, 'Year'],
  [0, 'All'],
]
const SPAN_KEY = 'marumado.rhythm.stats.days'
/** An hour of the day needs this many minutes at the PC over the span before it says anything. */
const ENOUGH = 30

const ENDS: Record<string, string> = { call: 'A call', project: 'Another project', idle: 'Idle', away: 'PC locked or off', other: 'Another app' }
const RECORDS: Record<string, [string, (r: RecordRow) => string]> = {
  present: ['Most time at the PC', (r) => hm(r.value)],
  sitting: ['Longest sitting', (r) => hm(r.value)],
  latest: ['Latest night', (r) => clock(r.at!)],
  focus_day: ['Most focus in a day', (r) => hm(r.value)],
  focus_block: ['Longest focus block', (r) => hm(r.value)],
  agents_day: ['Most agent time in a day', (r) => hm(r.value)],
  agents_peak: ['Most agents at once', (r) => String(r.value)],
}

const dayWord = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
const hourWord = (h: number) => `${String(h).padStart(2, '0')}:00`
const times = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`
const took = (minutes: number | null) => (minutes === null ? '—' : minutes < 1 ? '<1 min' : hm(Math.round(minutes)))
const few = (n: number) => (n >= 10 ? String(Math.round(n)) : n.toFixed(1))
/** Minutes past midnight as a time of day: past 1440, the next morning. */
const wall = (minutes: number) => clock(new Date(2026, 0, 1, 0, minutes).getTime())
const share = (n: number, total: number) => (total ? (n / total) * 100 : 0)

export function StatsView() {
  const [days, setDaysState] = useState(() => {
    const kept = localStorage.getItem(SPAN_KEY)
    return SPANS.find(([n]) => String(n) === kept)?.[0] ?? 30
  })
  const setDays = (n: number) => {
    setDaysState(n)
    localStorage.setItem(SPAN_KEY, String(n))
  }
  const { data: d, error, loading } = usePoll<Stats>(`rhythm/stats?days=${days}&tz=${TZ}`, 10 * 60_000)
  if (!d) return <div className="sheet__empty">{error ? `Couldn't read the stats: ${error.message}` : 'Adding up your days…'}</div>
  return (
    <div className="rh-st" aria-busy={loading}>
      <div className="seg rh-ls__seg" role="group" aria-label="Over the last">
        {SPANS.map(([n, label]) => (
          <button key={n} type="button" className="seg__btn" aria-pressed={days === n} onClick={() => setDays(n)}>
            {label}
          </button>
        ))}
      </div>
      {!d.recorded ? (
        <p className="rh-nothing">Nothing recorded in this span.</p>
      ) : (
        <>
          <Lead d={d} />
          <Focus d={d} />
          <Changes d={d} />
          <Agents d={d} days={days} />
          {d.music && <MusicPart m={d.music} />}
          <Habits d={d} />
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- pieces

type Fig = [label: string, value: string, note: ReactNode]

function Figures({ figs }: { figs: (Fig | null | false)[] }) {
  return (
    <dl className="rh-read__figs">
      {figs.filter((f) => !!f).map(([k, v, note]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
          <dd className="rh-read__note">{note}</dd>
        </div>
      ))}
    </dl>
  )
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rhythm__section rh-st__part" aria-label={title}>
      <h3 className="rhythm__h">{title}</h3>
      {children}
    </section>
  )
}

type Column = { key: string; value: number | null; says: string; tick?: string; off?: boolean }

/** A column each, in a well, the tallest named at its head; an empty one has nothing to say. */
function Columns({ title, cols, top }: { title: string; cols: Column[]; top: (max: number) => string }) {
  const max = Math.max(0, ...cols.map((c) => c.value ?? 0))
  const style = { '--n': cols.length } as CSSProperties
  return (
    <figure className="rh-st__cols">
      <figcaption>
        <span>{title}</span>
        {max > 0 && <span className="rh-num">top {top(max)}</span>}
      </figcaption>
      <ul className="rh-ls__strip" style={style} data-dense={cols.length > 31 || undefined}>
        {cols.map((c) => (
          <li key={c.key} className={`rh-ls__daycol${c.off ? ' rh-ls__daycol--end' : ''}`} title={c.says}>
            {!!c.value && <i style={{ height: `${Math.max(3, (c.value / max) * 100)}%` }} />}
            <span className="sr-only">{c.says}</span>
          </li>
        ))}
      </ul>
      <div className="rh-ls__ticks" style={style} aria-hidden="true">
        {cols.map((c, i) => c.tick && <span key={c.key} style={{ gridColumn: `${i + 1} / span ${Math.min(Math.ceil(cols.length / 8), cols.length - i)}` }}>{c.tick}</span>)}
      </div>
    </figure>
  )
}

/** A reading for each hour of the day; hours you are hardly here at are left empty. */
function byHour(here: number[], of: (h: number) => number, says: (v: number) => string): Column[] {
  return here.map((n, h) => {
    const value = n >= ENOUGH ? of(h) : null
    return { key: String(h), value, tick: h % 3 ? undefined : String(h), says: `${hourWord(h)} to ${hourWord((h + 1) % 24)}: ${value === null ? 'too little time here to say' : says(value)}` }
  })
}

const peak = (cols: Column[]) => cols.reduce<Column | null>((a, c) => (c.value && c.value > (a?.value ?? 0) ? c : a), null)

// ---------------------------------------------------------------- the parts

/** The one no other tracker has: how much work your agents did for each hour of yours. */
function Lead({ d }: { d: Stats }) {
  const ratio = d.present ? d.agents.minutes / d.present : 0
  return (
    <section className="rh-read" aria-label="The span in figures">
      <div>
        <h3 className="rhythm__h">Agent hours for each of yours</h3>
        <p className="rh-ls__value">{d.present ? few(ratio) : '—'}</p>
        <p className="rh-ls__context">
          {hm(d.agents.minutes)} of agent work, {hm(d.present)} at the PC
        </p>
      </div>
      <Figures
        figs={[
          ['A day at the PC', d.present_days ? hm(Math.round(d.present / d.present_days)) : '—', `on ${times(d.present_days, 'day')}${d.since && d.since > d.start ? `, since ${dayWord(d.since)}` : ''}`],
          ['In focus', d.present ? pct(d.focus.minutes, d.present) : '—', `${hm(d.focus.minutes)} in ${times(d.focus.blocks, 'block')}`],
          ['Changes of app', d.present ? few((d.changes.apps / d.present) * 60) : '—', 'in an hour at the PC'],
          ['Agents at once', d.agents.any ? few(d.agents.minutes / d.agents.any) : '—', d.agents.any ? `when any works; ${d.agents.peak} at most` : 'none worked'],
        ]}
      />
    </section>
  )
}

function Focus({ d }: { d: Stats }) {
  const cols = byHour(d.hours.here, (h) => share(d.hours.focus[h], d.hours.here[h]), (v) => `${Math.round(v)}% of your time in focus`)
  const best = peak(cols)
  const { now, best: longest } = d.focus.streak
  if (!d.focus.blocks)
    return (
      <Part title="Focus">
        <p className="rh-nothing">No focus block in this span: 25 minutes or more on one project or in code, with no call and hardly any chat.</p>
      </Part>
    )
  return (
    <Part title="Focus">
      <Figures
        figs={[
          ['Best hour', best ? hourWord(Number(best.key)) : '—', best ? `${Math.round(best.value!)}% of it in focus` : 'too early to say'],
          ['A block', hm(Math.round(d.focus.minutes / d.focus.blocks)), 'on average'],
          ['Days in a row', String(now), `with a focus block; ${longest} at best. Days off don’t count`],
        ]}
      />
      <Columns title="Share of your time in focus, by hour of the day" cols={cols} top={(m) => `${Math.round(m)}%`} />
      <Ends ends={d.focus.ends} />
    </Part>
  )
}

/** What cut the blocks short, as a share of them. */
function Ends({ ends }: { ends: Record<string, number> }) {
  const rows = Object.entries(ends)
  const total = rows.reduce((a, [, n]) => a + n, 0)
  if (!total) return null
  return (
    <div className="rh-st__table">
      <table>
        <caption>What ended your focus</caption>
        <tbody>
          {rows.map(([k, n]) => (
            <tr key={k}>
              <th scope="row">{ENDS[k] ?? CATEGORY_WORDS[k] ?? k}</th>
              <td className="rh-st__bar">
                <span className="rh-ls__meter" aria-hidden="true">
                  <i className="rh-st__fill" style={{ width: `${share(n, total)}%` }} />
                </span>
              </td>
              <td>{times(n, 'block')}</td>
              <td className="rh-quiet">{pct(n, total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Changes({ d }: { d: Stats }) {
  const c = d.changes
  const cols = byHour(d.hours.here, (h) => (d.hours.changes[h] / d.hours.here[h]) * 60, (v) => `${few(v)} changes of app an hour`)
  const worst = peak(cols)
  const back = (r: Waits & { lost: number }, what: string): Fig | false =>
    r.n > 0 && [`Back at work after ${what}`, r.median! < 1 ? 'at once' : took(r.median), `half the time; 9 in 10 within ${took(r.p90)}${r.lost ? `. ${times(r.lost, 'time')} not within 2 h` : ''}`]
  return (
    <Part title="Changing app">
      <Figures
        figs={[
          ['A stretch in one app', took(c.stretch), `half are shorter; 1 in 10 lasts ${took(c.stretch_long)} or more`],
          ['Changes of project', d.present ? few((c.projects / d.present) * 60) : '—', 'in an hour at the PC'],
          worst && ['Most broken up', hourWord(Number(worst.key)), `${few(worst.value!)} changes an hour`],
          back(d.recovery.call, 'a call'),
          back(d.recovery.chat, 'a chat'),
        ]}
      />
      <Columns title="Changes of app an hour, by hour of the day" cols={cols} top={few} />
      {c.moves.length > 0 && (
        <div className="rh-st__table">
          <table>
            <caption>Where you go next</caption>
            <thead>
              <tr>
                <th scope="col">From</th>
                <th scope="col" className="rh-st__name">To</th>
                <th scope="col">Times</th>
                <th scope="col">Of leaving it</th>
                <th scope="col">Only a look</th>
              </tr>
            </thead>
            <tbody>
              {c.moves.map((m) => (
                <tr key={`${m.from}\n${m.to}`}>
                  <th scope="row">
                    <Secret>{m.from}</Secret>
                  </th>
                  <td className="rh-st__name">
                    <Secret>{m.to}</Secret>
                  </td>
                  <td>{m.times.toLocaleString()}</td>
                  <td>{pct(m.share, 1)}</td>
                  <td className="rh-quiet">{m.back ? pct(m.back, m.times) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="rh-edit__hint">
        A minute keeps only the app most in front, so a glance shorter than that isn’t counted. Only a look: back in the first app within 2 minutes.
      </p>
    </Part>
  )
}

/** Past this many days, a column a week. */
const DENSE = 92
const weekly = (d: Stats) => {
  const from = d.since && d.since > d.start ? d.since : d.start
  return (new Date(d.today).getTime() - new Date(from).getTime()) / 86_400_000 >= DENSE
}

/** Every calendar day of the span, or its weeks when there are too many to tell apart. */
function calendar(d: Stats, of: (r: DayRow) => number, what: string): Column[] {
  const by = new Map(d.days.map((r) => [r.day, r]))
  const from = d.since && d.since > d.start ? d.since : d.start
  const all: string[] = []
  for (const t = new Date(`${from}T12:00:00`); ; t.setDate(t.getDate() + 1)) {
    const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
    if (day > d.today) break
    all.push(day)
  }
  const value = (day: string) => (by.has(day) ? of(by.get(day)!) : 0)
  const short = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString([], { day: 'numeric', month: 'short' })
  if (!weekly(d)) {
    const step = Math.ceil(all.length / 8)
    return all.map((day, i) => ({
      key: day, value: value(day), tick: i % step ? undefined : short(day), off: [0, 6].includes(new Date(`${day}T12:00:00`).getDay()),
      says: `${dayWord(day)}: ${value(day) ? `${hm(value(day))} ${what}` : 'nothing'}`,
    }))
  }
  const weeks: string[][] = []
  for (const day of all) {
    if (!weeks.length || new Date(`${day}T12:00:00`).getDay() === 1) weeks.push([])
    weeks[weeks.length - 1].push(day)
  }
  const step = Math.ceil(weeks.length / 8)
  return weeks.map((w, i) => {
    const n = w.reduce((a, day) => a + value(day), 0)
    return { key: w[0], value: n, tick: i % step ? undefined : short(w[0]), says: `Week from ${dayWord(w[0])}: ${n ? `${hm(n)} ${what}` : 'nothing'}` }
  })
}

function Agents({ d, days }: { d: Stats; days: number }) {
  const { data: s, error } = usePoll<Spending>(`rhythm/stats/usage?days=${days}&tz=${TZ}`, 10 * 60_000)
  const rows: [string, Waits, Waits][] = [
    ['A task’s question', d.tasks.blocked_here, d.tasks.blocked_away],
    ['A task to review', d.tasks.review_here, d.tasks.review_away],
    ['Any agent, estimated', d.waits.here, d.waits.away],
  ]
  const shown = rows.filter(([, a, b]) => a.n + b.n > 0)
  const costs = !!s && s.cost > 0
  const hours = (s?.present ?? 0) / 60
  const per = weekly(d) ? 'week' : 'day'
  const cells = (w: Waits) => (
    <>
      <td>{took(w.median)}</td>
      <td>{took(w.p90)}</td>
      <td className="rh-quiet">{w.n || '—'}</td>
    </>
  )
  return (
    <Part title="You and your agents">
      <Figures
        figs={[
          ['Worked without you', d.agents.minutes ? pct(d.agents.away, d.agents.minutes) : '—', `${hm(d.agents.away)} while you were away`],
          !!s && s.tokens > 0 && ['Tokens for each hour of yours', hours ? tokens(s.tokens / hours) : '—', `${tokens(s.tokens)} in all`],
          costs && ['Cost for each hour of yours', hours ? dollars(s.cost / hours) : '—', `${dollars(s.cost)} in all, at API prices`],
          costs && ['Spent while you were away', dollars(s.away_cost), `${pct(s.away_cost, s.cost)} of it, hour by hour`],
        ]}
      />
      {error && <p className="notice">Couldn’t read what the agents used: {error.message}</p>}
      {!!s && (s.trouble.length > 0 || s.left_out.length > 0) && (
        <p className="rh-edit__hint">
          Tokens and cost leave out <Secret>{[...s.trouble, ...s.left_out].join(', ')}</Secret>
          {s.left_out.length > 0 ? ': another machine’s Marumado gives its usage by the day, not the hour.' : ', which couldn’t be read.'}
        </p>
      )}
      <div className="rh-st__pair">
        <Columns title={`You at the PC, by ${per}`} cols={calendar(d, (r) => r.present, 'at the PC')} top={hm} />
        <Columns title={`Your agents at work, by ${per}`} cols={calendar(d, (r) => r.agents, 'of agent work')} top={hm} />
      </div>
      {shown.length > 0 && (
        <div className="rh-st__table">
          <table>
            <caption>How long they waited on you</caption>
            <thead>
              <tr>
                <td />
                <th scope="colgroup" colSpan={3}>
                  You were at the PC
                </th>
                <th scope="colgroup" colSpan={3}>
                  You were away
                </th>
              </tr>
              <tr>
                <td />
                {(['here', 'away'] as Where[]).flatMap((w) => [
                  <th key={`${w}half`} scope="col">Half within</th>,
                  <th key={`${w}nine`} scope="col">9 in 10</th>,
                  <th key={`${w}n`} scope="col">Times</th>,
                ])}
              </tr>
            </thead>
            <tbody>
              {shown.map(([label, a, b]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  {cells(a)}
                  {cells(b)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="rh-edit__hint">
        Tasks are timed from their own record. The estimate covers every agent, from how many were waiting each minute: a finished one waits until you look at
        it.
      </p>
    </Part>
  )
}

function MusicPart({ m }: { m: Music }) {
  const withIt = share(m.focus_with, m.with)
  const without = share(m.focus_without, m.without)
  const enough = m.with >= 60 && m.without >= 60
  const top = Math.max(1, ...m.artists.map((a) => share(a.focus, a.minutes)))
  return (
    <Part title="With music">
      <Figures
        figs={[
          ['In focus with music', m.with ? `${Math.round(withIt)}%` : '—', `of ${hm(m.with)} at the PC`],
          ['In focus without', m.without ? `${Math.round(without)}%` : '—', `of ${hm(m.without)}, the same days`],
          ['Changes of app with it', m.with ? few((m.changes_with / m.with) * 60) : '—', m.without ? `an hour; ${few((m.changes_without / m.without) * 60)} without` : 'an hour'],
          m.named > 0 && ['Heard again', pct(m.named - m.different, m.named), `${m.different.toLocaleString()} different tracks in ${times(m.named, 'play')}`],
          m.plays > 0 && ['Skipped', pct(m.skips, m.plays), 'gone in about a minute'],
        ]}
      />
      {m.artists.length > 0 && (
        <div className="rh-st__table">
          <table>
            <caption>Artists you focus to most</caption>
            <tbody>
              {m.artists.map((a) => (
                <tr key={a.name}>
                  <th scope="row">
                    <Secret>{a.name}</Secret>
                  </th>
                  <td className="rh-st__bar">
                    <span className="rh-ls__meter" aria-hidden="true">
                      <i className="rh-st__fill" style={{ width: `${(share(a.focus, a.minutes) / top) * 100}%` }} />
                    </span>
                  </td>
                  <td>{Math.round(share(a.focus, a.minutes))}%</td>
                  <td className="rh-quiet">of {hm(a.minutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="rh-edit__hint">
        {enough ? 'These go together; it doesn’t mean one causes the other.' : 'Less than an hour on one side: too early to compare.'} Artists count from 30 minutes at the PC.
        Tracks are kept 30 days, so “heard again” covers those.
      </p>
    </Part>
  )
}

function Habits({ d }: { d: Stats }) {
  const { weekdays: wk, weekends: we, overnight } = d.habits
  const about = (s: Spread) => (s ? `give or take ${hm(s.spread)}` : '')
  const later = wk.start && we.start ? we.start.median - wk.start.median : null
  const any = wk.days + we.days > 0
  return (
    <Part title="Habits and records">
      {any && (
        <Figures
          figs={[
            wk.start && ['Weekdays start', wall(wk.start.median), about(wk.start)],
            wk.end && ['Weekdays end', wall(wk.end.median), about(wk.end)],
            we.start && ['Weekends start', wall(we.start.median), later === null ? about(we.start) : Math.abs(later) < 10 ? 'like weekdays' : `${hm(Math.abs(later))} ${later > 0 ? 'later' : 'earlier'} than weekdays`],
            we.present !== null && ['A weekend day', hm(we.present), wk.present !== null ? `at the PC; a weekday, ${hm(wk.present)}` : 'at the PC'],
            overnight && ['Away overnight', hm(overnight.median), about(overnight)],
          ]}
        />
      )}
      {d.records.length > 0 && (
        <div className="rh-st__table">
          <table>
            <caption>Records of this span</caption>
            <tbody>
              {d.records.map((r) => (
                <tr key={r.kind}>
                  <th scope="row">{RECORDS[r.kind]?.[0] ?? r.kind}</th>
                  <td>{RECORDS[r.kind]?.[1](r) ?? r.value}</td>
                  <td className="rh-quiet rh-st__when">
                    {dayWord(r.day)}
                    {r.at !== null && r.kind !== 'latest' && `, ${clock(r.at)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="rh-edit__hint">Times are the middle day’s, over days with 30 minutes or more at the PC.</p>
    </Part>
  )
}
