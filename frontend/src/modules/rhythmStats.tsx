import { useState, type CSSProperties, type ReactNode } from 'react'
import { dollars, tokens } from '../lib/format'
import { Secret } from '../lib/streaming'
import { usePoll } from '../lib/usePoll'
import { CATEGORY_WORDS, clock, hm, pct, TZ } from './rhythmUtil'

/* Rhythm's Stats tab: what the order of your minutes says over many days (GET rhythm/stats, backend
   core/rhythm_stats.py). The span's one reading leads on a graphite face; then each part opens with a sentence that says
   what its figures mean, a few figures at size, and the instrument that suits it: focus on a 24-hour dial, you and your
   agents on one baseline, changes of app by hour, records as numerals in wells. */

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
const SPAN_WORDS: Record<number, string> = { 7: 'last 7 days', 30: 'last 30 days', 90: 'last 90 days', 365: 'last year', 0: 'since the start' }
const SPAN_KEY = 'marumado.rhythm.stats.days'
/** An hour of the day needs this many minutes at the PC over the span before it says anything. */
const ENOUGH = 30
/** The parts of a day, as Listening names them: [name, plural, first hour, hours]. */
const DAY_PARTS: [string, string, number, number][] = [
  ['morning', 'mornings', 5, 7],
  ['afternoon', 'afternoons', 12, 5],
  ['evening', 'evenings', 17, 5],
  ['night', 'nights', 22, 7],
]

const ENDS: Record<string, string> = { call: 'A call', project: 'Another project', idle: 'Idle', away: 'PC locked or off', other: 'Another app' }
const RECORDS: Record<string, [string, (r: RecordRow) => ReactNode]> = {
  present: ['Most time at the PC', (r) => <Dur m={r.value} />],
  sitting: ['Longest sitting', (r) => <Dur m={r.value} />],
  latest: ['Latest night', (r) => <Clock text={clock(r.at!)} />],
  focus_day: ['Most focus in a day', (r) => <Dur m={r.value} />],
  focus_block: ['Longest focus block', (r) => <Dur m={r.value} />],
  agents_day: ['Most agent time in a day', (r) => <Dur m={r.value} />],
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
const weekend = (day: string) => [0, 6].includes(new Date(`${day}T12:00:00`).getDay())
/** A duration for a sentence: whole hours past ten, where the minutes are noise. */
const rough = (m: number) => (m >= 600 ? `${Math.round(m / 60)} h` : hm(Math.round(m)))
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)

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
          <Lead d={d} span={SPAN_WORDS[days]} />
          <Focus d={d} />
          <Agents d={d} days={days} />
          <Changes d={d} />
          {d.music && <MusicPart m={d.music} />}
          <Habits d={d} />
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- pieces

type Fig = [label: string, value: ReactNode, note: ReactNode]

/** A few figures at size: the name, the value in mono, one short line on what it means. */
function Big({ figs, small }: { figs: (Fig | null | false)[]; small?: boolean }) {
  return (
    <dl className={`rh-st__big${small ? ' rh-st__big--small' : ''}`}>
      {figs.filter((f) => !!f).map(([k, v, note]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd className="rh-st__val">{v}</dd>
          {note && <dd className="rh-st__note">{note}</dd>}
        </div>
      ))}
    </dl>
  )
}

/** A part: its name, then the sentence its figures add up to, if they add up to one. */
function Part({ title, says, children, className }: { title: string; says?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rh-st__part${className ? ` ${className}` : ''}`} aria-label={title}>
      <header className="rh-st__head">
        <h3 className="rh-st__title">{title}</h3>
        {says && <p className="rh-st__says">{says}</p>}
      </header>
      {children}
    </section>
  )
}

const Num = ({ children }: { children: ReactNode }) => <span className="rh-num">{children}</span>

/** A duration set at size: the numbers full, their units small, so "4h 32" reads before "4 h 32". */
function Dur({ m }: { m: number }) {
  const n = Math.round(m)
  if (n < 60) return <>{n}<span className="rh-st__unit"> min</span></>
  return (
    <>
      {Math.floor(n / 60)}
      <span className="rh-st__unit">h</span> {String(n % 60).padStart(2, '0')}
    </>
  )
}

/** A time of day set at size, its AM or PM small. */
function Clock({ text }: { text: string }) {
  const [, t, ap] = text.match(/^(.*?)\s*([AaPp]\.?[Mm]\.?)$/) ?? ['', text, '']
  return (
    <>
      {t}
      {ap && <span className="rh-st__unit"> {ap}</span>}
    </>
  )
}

type Column = { key: string; value: number | null; says: string; tick?: string; off?: boolean }

/** Tick labels under a row of columns, about eight across. */
function Ticks({ cols }: { cols: Column[] }) {
  const style = { '--n': cols.length } as CSSProperties
  return (
    <div className="rh-ls__ticks" style={style} aria-hidden="true">
      {cols.map((c, i) => c.tick && <span key={c.key} style={{ gridColumn: `${i + 1} / span ${Math.min(Math.ceil(cols.length / 8), cols.length - i)}` }}>{c.tick}</span>)}
    </div>
  )
}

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
      <Ticks cols={cols} />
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
      key: day, value: value(day), tick: i % step ? undefined : short(day), off: weekend(day),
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

// ---------------------------------------------------------------- the parts

/** The one no other tracker has, on a graphite face: how much work your agents did for each hour of yours. */
function Lead({ d, span }: { d: Stats; span: string }) {
  const ratio = d.present ? d.agents.minutes / d.present : 0
  return (
    <section className="rh-st__lead" aria-label="The span in one reading">
      <div className="rh-st__leadtop">
        <div className="rh-st__reading">
          <h3 className="rh-st__leadname">Agent hours for each of yours · {span}</h3>
          <p className="rh-st__huge">
            {d.present ? few(ratio) : '—'}
            {d.present > 0 && <span className="rh-st__x">×</span>}
          </p>
        </div>
        <p className="rh-st__leadsays">
          {d.agents.minutes ? (
            <>
              Your agents worked <span className="rh-num rh-st__them">{rough(d.agents.minutes)}</span> to your <span className="rh-num rh-st__you">{rough(d.present)}</span>
              {d.agents.away > 0 ? (
                <>
                  , and <Num>{pct(d.agents.away, d.agents.minutes)}</Num> of it while you were away.
                </>
              ) : (
                ', all of it while you were here.'
              )}
            </>
          ) : (
            <>
              No agent worked in this span; you were at the PC for <Num>{rough(d.present)}</Num>.
            </>
          )}
        </p>
      </div>
      <Big
        figs={[
          ['A day at the PC', d.present_days ? <Dur key="v" m={d.present / d.present_days} /> : '—', `on ${times(d.present_days, 'day')}${d.since && d.since > d.start ? `, since ${dayWord(d.since)}` : ''}`],
          ['In focus', d.present ? pct(d.focus.minutes, d.present) : '—', `${hm(d.focus.minutes)} in ${times(d.focus.blocks, 'block')}`],
          ['Changes of app', d.present ? <>{few((d.changes.apps / d.present) * 60)}<span className="rh-st__unit"> /h</span></> : '—', 'at the PC'],
          ['Agents at once', d.agents.any ? few(d.agents.minutes / d.agents.any) : '—', d.agents.any ? `when any works; ${d.agents.peak} at most` : 'none worked'],
        ]}
      />
    </section>
  )
}

/** Which part of the day holds the most focus, said plainly; nothing when there is too little to tell. */
function focusSays(d: Stats): ReactNode {
  const parts = DAY_PARTS.map(([name, plural, from, n]) => {
    const hours = Array.from({ length: n }, (_, i) => (from + i) % 24)
    const here = hours.reduce((a, h) => a + d.hours.here[h], 0)
    const focus = hours.reduce((a, h) => a + d.hours.focus[h], 0)
    return { name, plural, here, value: share(focus, here) }
  }).filter((p) => p.here >= 60)
  if (!parts.length) return null
  const sorted = [...parts].sort((a, b) => b.value - a.value)
  const best = sorted[0]
  const worst = sorted[sorted.length - 1]
  if (sorted.length < 2 || best.value - worst.value < 10)
    return (
      <>
        Focus holds about level through your day, near <Num>{Math.round(share(d.focus.minutes, d.present))}%</Num>.
      </>
    )
  return (
    <>
      Your {best.plural} are your best: <Num>{Math.round(best.value)}%</Num> in focus, against <Num>{Math.round(worst.value)}%</Num> in the {worst.name}.
    </>
  )
}

const DIAL_IN = 44
const DIAL_OUT = 84

/** Focus by hour on a 24-hour dial, midnight at the top: a wedge per hour as long as its share in focus, the best one in
    graphite and read in the middle. An hour with too little time here is a stub. */
function FocusDial({ cols }: { cols: Column[] }) {
  const best = peak(cols)
  const max = Math.max(1, best?.value ?? 0)
  const at = (h: number, r: number) => {
    const a = (h / 24) * 2 * Math.PI - Math.PI / 2
    return `${(100 + r * Math.cos(a)).toFixed(2)} ${(100 + r * Math.sin(a)).toFixed(2)}`
  }
  const wedge = (h: number, r: number) => {
    const a = h + 0.1
    const b = h + 0.9
    return `M${at(a, DIAL_IN)} L${at(a, r)} A${r} ${r} 0 0 1 ${at(b, r)} L${at(b, DIAL_IN)} A${DIAL_IN} ${DIAL_IN} 0 0 0 ${at(a, DIAL_IN)}Z`
  }
  return (
    <div className="rh-st__dial">
      <svg viewBox="0 0 200 200" role="img" aria-label={best ? `Share of your time in focus by hour of the day; the best is ${hourWord(Number(best.key))}, ${Math.round(best.value!)}% in focus` : 'Share of your time in focus by hour of the day'}>
        <circle className="rh-st__dialring" cx="100" cy="100" r={DIAL_OUT + 6} />
        {[0, 6, 12, 18].map((h) => {
          const [x, y] = at(h, DIAL_OUT + 6).split(' ')
          return (
            <text key={h} x={x} y={y} className="rh-st__dialnum" textAnchor="middle" dominantBaseline="central">
              {String(h).padStart(2, '0')}
            </text>
          )
        })}
        {cols.map((c, h) => (
          <path
            key={c.key}
            className={c.value === null ? 'rh-st__wedge--empty' : c === best ? 'rh-st__wedge--best' : 'rh-st__wedge'}
            d={wedge(h, c.value === null ? DIAL_IN + 4 : DIAL_IN + 4 + (c.value / max) * (DIAL_OUT - DIAL_IN - 4))}
          >
            <title>{c.says}</title>
          </path>
        ))}
      </svg>
      {best && (
        <div className="rh-st__dialmid" aria-hidden="true">
          <span className="rh-st__dialcap">Best hour</span>
          <span className="rh-st__dialval">{hourWord(Number(best.key))}</span>
          <span className="rh-st__dialcap rh-num">{Math.round(best.value!)}% focus</span>
        </div>
      )}
    </div>
  )
}

function Focus({ d }: { d: Stats }) {
  const cols = byHour(d.hours.here, (h) => share(d.hours.focus[h], d.hours.here[h]), (v) => `${Math.round(v)}% of your time in focus`)
  const { now, best: longest } = d.focus.streak
  if (!d.focus.blocks)
    return (
      <Part title="Focus" says="No focus block in this span.">
        <p className="rh-nothing">A block is 25 minutes or more on one project or in code, with no call and hardly any chat.</p>
      </Part>
    )
  return (
    <Part title="Focus" says={focusSays(d)} className="rh-st__focus">
      <FocusDial cols={cols} />
      <div className="rh-st__side">
        <Big
          figs={[
            ['A block, on average', <Dur key="v" m={d.focus.minutes / d.focus.blocks} />, null],
            ['Days in a row', <>{now}<span className="rh-st__unit"> / best {longest}</span></>, 'with a focus block; days off don’t count'],
          ]}
        />
        <Ends ends={d.focus.ends} />
      </div>
    </Part>
  )
}

/** What cut the blocks short: one groove, largest first, from solid to pale. */
function Ends({ ends }: { ends: Record<string, number> }) {
  const rows = Object.entries(ends).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
  const total = rows.reduce((a, [, n]) => a + n, 0)
  if (!total) return null
  const tone = (i: number) => ({ '--tone': `${Math.max(100 - i * 22, 25)}%` }) as CSSProperties
  const name = (k: string) => ENDS[k] ?? CATEGORY_WORDS[k] ?? k
  return (
    <div className="rhythm__section rh-mix">
      <h4 className="rh-st__sub">What ended it, over {times(total, 'block')}</h4>
      <div className="rh-mix__groove rh-st__groove" aria-hidden="true">
        {rows.map(([k, n], i) => (
          <i key={k} className="rh-mix__ramp" style={{ flexGrow: n, ...tone(i) }} title={`${name(k)}: ${times(n, 'block')}`} />
        ))}
      </div>
      <ul className="rh-mix__key">
        {rows.map(([k, n], i) => (
          <li key={k}>
            <span className="rh-mix__swatch rh-mix__ramp" style={tone(i)} />
            <span className="rh-mix__name">{name(k)}</span>
            <span className="rh-mix__val">{pct(n, total)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** You above the line, your agents below it, on the same days and one scale. */
function Baseline({ d }: { d: Stats }) {
  const you = calendar(d, (r) => r.present, 'at the PC')
  const them = calendar(d, (r) => r.agents, 'of agent work')
  const max = Math.max(1, ...you.map((c) => c.value ?? 0), ...them.map((c) => c.value ?? 0))
  const style = { '--n': you.length } as CSSProperties
  const half = (cols: Column[], cls: string) => (
    <ul className={`rh-st__half ${cls}`} style={style} data-dense={cols.length > 31 || undefined}>
      {cols.map((c) => (
        <li key={c.key} className={c.off ? 'rh-st__off' : undefined} title={c.says}>
          {!!c.value && <i style={{ height: `${Math.max(2, (c.value / max) * 100)}%` }} />}
          <span className="sr-only">{c.says}</span>
        </li>
      ))}
    </ul>
  )
  return (
    <figure className="rh-st__base">
      <figcaption>
        <span>
          <span className="rh-st__key rh-st__key--you" /> You at the PC, above · <span className="rh-st__key rh-st__key--them" /> your agents, below · by{' '}
          {weekly(d) ? 'week' : 'day'}
        </span>
        <span className="rh-num">top {hm(max)}</span>
      </figcaption>
      <div className="rh-st__plot">
        {half(you, 'rh-st__half--up')}
        {half(them, 'rh-st__half--down')}
      </div>
      <Ticks cols={you} />
    </figure>
  )
}

/** How the agents' days set against yours, said plainly. */
function agentsSays(d: Stats): ReactNode {
  if (!d.agents.minutes) return null
  const ends = d.days.filter((r) => weekend(r.day))
  const works = d.days.filter((r) => !weekend(r.day))
  if (ends.length >= 2 && works.length >= 2) {
    const you = [mean(works.map((r) => r.present)), mean(ends.map((r) => r.present))]
    const them = [mean(works.map((r) => r.agents)), mean(ends.map((r) => r.agents))]
    if (you[1] < you[0] * 0.5 && them[1] >= them[0] * 0.5 && them[1] >= 30)
      return (
        <>
          On weekends you rest. <span className="rh-st__them">They don’t.</span>
        </>
      )
  }
  const days = d.days.filter((r) => r.present > 0)
  const more = days.filter((r) => r.agents > r.present).length
  if (!days.length) return null
  return more === days.length ? (
    <>
      They worked longer than you <span className="rh-st__them">every day</span> you were here.
    </>
  ) : (
    <>
      They worked longer than you on <Num>{more}</Num> of your <Num>{days.length}</Num> days.
    </>
  )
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
  const cells = (w: Waits) => (
    <>
      <td>{took(w.median)}</td>
      <td>{took(w.p90)}</td>
      <td className="rh-quiet">{w.n || '—'}</td>
    </>
  )
  return (
    <Part title="You and your agents" says={agentsSays(d)}>
      <Big
        figs={[
          ['Worked without you', d.agents.minutes ? pct(d.agents.away, d.agents.minutes) : '—', `${hm(d.agents.away)} while you were away`],
          !!s && s.tokens > 0 && ['Tokens an hour of yours', hours ? tokens(s.tokens / hours) : '—', `${tokens(s.tokens)} in all`],
          costs && ['Cost an hour of yours', hours ? dollars(s.cost / hours) : '—', `${dollars(s.cost)} in all, at API prices`],
          costs && ['Spent while away', dollars(s.away_cost), `${pct(s.away_cost, s.cost)} of it`],
        ]}
      />
      {error && <p className="notice">Couldn’t read what the agents used: {error.message}</p>}
      <Baseline d={d} />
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
      <p className="rh-st__foot">
        Tasks are timed from their own record; the estimate covers every agent, from how many were waiting each minute.
        {!!s && (s.trouble.length > 0 || s.left_out.length > 0) && (
          <>
            {' '}
            Tokens and cost leave out <Secret>{[...s.trouble, ...s.left_out].join(', ')}</Secret>
            {s.left_out.length > 0 ? ': another machine’s Marumado gives its usage by the day, not the hour.' : ', which couldn’t be read.'}
          </>
        )}
      </p>
    </Part>
  )
}

function Changes({ d }: { d: Stats }) {
  const c = d.changes
  const cols = byHour(d.hours.here, (h) => (d.hours.changes[h] / d.hours.here[h]) * 60, (v) => `${few(v)} changes of app an hour`)
  const worst = peak(cols)
  const rate = d.present ? (c.apps / d.present) * 60 : 0
  const back = (r: Waits & { lost: number }, what: string): Fig | false =>
    r.n > 0 && [`Back at work after ${what}`, r.median! < 1 ? 'at once' : <Dur key="v" m={r.median!} />, `half the time; 9 in 10 within ${took(r.p90)}`]
  const says = rate > 0 && (
    <>
      You change app every <Num>{took(60 / rate)}</Num>
      {worst && worst.value! > rate * 1.2 ? (
        <>
          ; around <Num>{hourWord(Number(worst.key))}</Num>, every <Num>{took(60 / worst.value!)}</Num>.
        </>
      ) : (
        '.'
      )}
    </>
  )
  return (
    <Part title="Changing app" says={says}>
      <Big
        small
        figs={[
          ['A stretch in one app', c.stretch === null ? '—' : c.stretch < 1 ? '<1 min' : <Dur key="v" m={c.stretch} />, `1 in 10 lasts ${took(c.stretch_long)} or more`],
          ['Changes of project', d.present ? <>{few((c.projects / d.present) * 60)}<span className="rh-st__unit"> /h</span></> : '—', 'at the PC'],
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
      <p className="rh-st__foot">
        A minute keeps only the app most in front, so a shorter glance isn’t counted. Only a look: back in the first app within 2 minutes.
        {(d.recovery.call.lost > 0 || d.recovery.chat.lost > 0) && ` ${times(d.recovery.call.lost + d.recovery.chat.lost, 'call or chat')} had no work within 2 h.`}
      </p>
    </Part>
  )
}

function MusicPart({ m }: { m: Music }) {
  const withIt = share(m.focus_with, m.with)
  const without = share(m.focus_without, m.without)
  const enough = m.with >= 60 && m.without >= 60
  const top = Math.max(1, ...m.artists.map((a) => share(a.focus, a.minutes)))
  const says =
    enough &&
    (Math.abs(withIt - without) < 5 ? (
      'Music makes little difference to your focus.'
    ) : (
      <>
        With music you’re in focus <Num>{Math.round(withIt)}%</Num> of the time; without, <Num>{Math.round(without)}%</Num>.
      </>
    ))
  return (
    <Part title="With music" says={says}>
      <Big
        small
        figs={[
          ['In focus with music', m.with ? `${Math.round(withIt)}%` : '—', `of ${hm(m.with)} at the PC`],
          ['In focus without', m.without ? `${Math.round(without)}%` : '—', `of ${hm(m.without)}, the same days`],
          ['Changes of app with it', m.with ? <>{few((m.changes_with / m.with) * 60)}<span className="rh-st__unit"> /h</span></> : '—', m.without ? `${few((m.changes_without / m.without) * 60)} without` : null],
          m.named > 0 && ['Heard again', pct(m.named - m.different, m.named), `${m.different.toLocaleString()} tracks in ${times(m.named, 'play')}`],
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
      <p className="rh-st__foot">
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
  const says = wk.start && wk.end && (
    <>
      A weekday runs from <Num>{wall(wk.start.median)}</Num> to <Num>{wall(wk.end.median)}</Num>.
    </>
  )
  return (
    <Part title="Habits and records" says={says}>
      {any && (
        <Big
          small
          figs={[
            we.start && ['Weekends start', <Clock key="v" text={wall(we.start.median)} />, later === null ? about(we.start) : Math.abs(later) < 10 ? 'like weekdays' : `${hm(Math.abs(later))} ${later > 0 ? 'later' : 'earlier'} than weekdays`],
            we.present !== null && ['A weekend day', <Dur key="v" m={we.present} />, wk.present !== null ? `at the PC; a weekday, ${hm(wk.present)}` : 'at the PC'],
            overnight && ['Away overnight', <Dur key="v" m={overnight.median} />, about(overnight)],
            wk.start && ['Weekdays start', <Clock key="v" text={wall(wk.start.median)} />, about(wk.start)],
            wk.end && ['Weekdays end', <Clock key="v" text={wall(wk.end.median)} />, about(wk.end)],
          ]}
        />
      )}
      {d.records.length > 0 && (
        <ul className="rh-st__records" aria-label="Records of this span">
          {d.records.map((r) => (
            <li key={r.kind}>
              <span className="rh-st__recval">{RECORDS[r.kind]?.[1](r) ?? r.value}</span>
              <span className="rh-st__recname">{RECORDS[r.kind]?.[0] ?? r.kind}</span>
              <span className="rh-st__recwhen">
                {dayWord(r.day)}
                {r.at !== null && r.kind !== 'latest' && `, ${clock(r.at)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="rh-st__foot">Times are the middle day’s, over days with 30 minutes or more at the PC.</p>
    </Part>
  )
}
