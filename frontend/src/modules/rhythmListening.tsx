import { useMemo, useState, type CSSProperties } from 'react'
import { Icon } from '../components/Icon'
import { api } from '../lib/api'
import { Secret, useStreaming } from '../lib/streaming'
import { toast } from '../lib/toast'
import { usePoll } from '../lib/usePoll'
import { Mix } from './rhythm'
import { clock, hm, message, TZ, type Settings } from './rhythmUtil'

/* Rhythm's Listening tab: what you listened to over a span (GET rhythm/music, backend core/rhythm.py `listening`), on
   a page of its own: what plays now; filters (the span, weekdays or weekends, a time of day, a source, an artist, a day,
   an hour), applied by the server so every figure follows them; the reading, its 24-hour clock and its days; then its
   artists, tracks and plays as tabs. */

type Play = { start: number; end: number; minutes: number; title: string; artist: string; source: string }
type Track = { title: string; artist: string; source: string; minutes: number; plays: number; first: number; last: number }
type Artist = { name: string; minutes: number; tracks: number; plays: number; last: number | null }
type Listening = {
  days: number
  start: number
  end: number
  cutoff: number
  partial: boolean
  total: number
  sources: Record<string, number>
  all_sources: Record<string, number>
  artists: Artist[]
  artist_count: number
  tracks: Track[]
  track_count: number
  by_day: { day: string; minutes: number }[]
  by_hour: number[]
  plays: Play[]
  play_count: number
  longest: { start: number; end: number; minutes: number } | null
  now: Play | null
}

const SPANS: [number, string][] = [
  [1, 'Today'],
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
  [365, 'Year'],
]
const SPAN_KEY = 'marumado.rhythm.listening.days'
type Sub = '' | 'tracks' | 'history'
const SUBS: [Sub, string][] = [
  ['', 'Artists'],
  ['tracks', 'Tracks'],
  ['history', 'History'],
]
const PAGE = 30

type Layout = 'grid' | 'list'
const LAYOUT_KEY = 'marumado.rhythm.listening.layout'

type Week = '' | 'weekdays' | 'weekends'
const WEEKS: [Week, string][] = [
  ['', 'Every day'],
  ['weekdays', 'Weekdays'],
  ['weekends', 'Weekends'],
]
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => (a + i) % 24)
/** Times of day, as the hours they cover. */
const PARTS: [string, string, number[] | null][] = [
  ['', 'Any time', null],
  ['morning', 'Morning', range(5, 12)],
  ['afternoon', 'Afternoon', range(12, 17)],
  ['evening', 'Evening', range(17, 22)],
  ['night', 'Night', range(22, 29)],
]

type Filters = { source: string; artist: string; day: string; hours: number[] | null; week: Week }
const NONE: Filters = { source: '', artist: '', day: '', hours: null, week: '' }
const sameHours = (a: number[] | null, b: number[] | null) => (a ?? []).join() === (b ?? []).join()
const partOf = (hours: number[] | null) => PARTS.find(([, , h]) => sameHours(h, hours))
const hourWord = (h: number) => `${String(h).padStart(2, '0')}:00`

type ArtistSort = 'minutes' | 'tracks' | 'plays'
const ARTIST_SORTS: [ArtistSort, string][] = [
  ['minutes', 'Most time'],
  ['tracks', 'Most tracks'],
  ['plays', 'Most plays'],
]
type TrackSort = 'minutes' | 'plays' | 'last' | 'first'
const TRACK_SORTS: [TrackSort, string][] = [
  ['minutes', 'Most time'],
  ['plays', 'Most plays'],
  ['last', 'Latest'],
  ['first', 'New'],
]

const dayWord = (day: string, long = false) =>
  new Date(`${day}T12:00:00`).toLocaleDateString([], long ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'short', day: 'numeric', month: 'short' })
const localDay = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const has = (q: string, ...texts: string[]) => !q || texts.some((t) => t.toLowerCase().includes(q))
const share = (n: number, total: number) => {
  const p = (n / Math.max(1, total)) * 100
  return p >= 1 ? `${Math.round(p)}%` : '<1%'
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function query(days: number, f: Filters) {
  const q = new URLSearchParams({ days: String(days) })
  if (f.source) q.set('source', f.source)
  if (f.artist) q.set('artist', f.artist)
  if (f.day) q.set('day', f.day)
  if (f.hours) q.set('hours', f.hours.join(','))
  if (f.week) q.set('week', f.week)
  return `rhythm/music?${q}&tz=${TZ}`
}

export function ListeningView({ settings, sub, onSaved }: { settings: Settings; sub: string; onSaved: () => Promise<void> }) {
  const [days, setDaysState] = useState(() => {
    const kept = Number(localStorage.getItem(SPAN_KEY))
    return SPANS.some(([n]) => n === kept) ? kept : 7
  })
  const [f, setF] = useState<Filters>(NONE)
  const set = (patch: Partial<Filters>) => setF((was) => ({ ...was, ...patch }))
  const setDays = (n: number) => {
    setDaysState(n)
    set({ day: '' })
    localStorage.setItem(SPAN_KEY, String(n))
  }
  const poll = usePoll<Listening>(query(days, f), 60_000)
  const d = poll.data
  const view: Sub = SUBS.some(([id]) => id === sub) ? (sub as Sub) : ''
  const [search, setSearch] = useState('')
  const [artistSort, setArtistSort] = useState<ArtistSort>('minutes')
  const [trackSort, setTrackSort] = useState<TrackSort>('minutes')
  const [layout, setLayoutState] = useState<Layout>(() => (localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid'))
  const setLayout = (l: Layout) => {
    setLayoutState(l)
    localStorage.setItem(LAYOUT_KEY, l)
  }

  if (!d) return <div className="sheet__empty">{poll.error ? `Couldn't read what you listened to: ${poll.error.message}` : 'Reading what you listened to…'}</div>

  const q = search.trim().toLowerCase()
  const filtered = f !== NONE && (f.source || f.artist || f.day || f.hours || f.week)
  const pickArtist = (name: string) => {
    set({ artist: name })
    setSearch('')
    window.location.hash = '#/m/rhythm/listening/tracks'
  }
  const sourceNames = Object.keys(d.all_sources)
  if (f.source && !sourceNames.includes(f.source)) sourceNames.push(f.source)

  const chips: [string, () => void][] = []
  if (f.artist) chips.push([f.artist, () => set({ artist: '' })])
  if (f.day) chips.push([dayWord(f.day, true), () => set({ day: '' })])

  // An hour picked on the clock is no part of the day: it shows as an option of its own while it holds.
  const part = partOf(f.hours)?.[0] ?? 'hour'
  const parts = PARTS.map(([id, label]): [string, string] => [id, label])
  if (part === 'hour' && f.hours) parts.push(['hour', `${hourWord(f.hours[0])} to ${hourWord((f.hours[0] + 1) % 24)}`])

  return (
    <div className="rh-ls" aria-busy={poll.loading}>
      <div className="rh-ls__filters" role="group" aria-label="Filter what you listened to">
        <Seg label="Over the last" options={SPANS} value={days} onPick={setDays} />
        <Choice label="Days" options={WEEKS} value={f.week} onPick={(week) => set({ week })} />
        <Choice label="Time of day" options={parts} value={part} onPick={(id) => id !== 'hour' && set({ hours: PARTS.find(([p]) => p === id)![2] })} />
        {sourceNames.length > 1 || f.source ? (
          <Choice label="Played on" options={[['', 'Everywhere'], ...sourceNames.map((s): [string, string] => [s, s])]} value={f.source} onPick={(source) => set({ source })} />
        ) : null}
        {chips.map(([label, drop]) => (
          <button key={label} type="button" className="rh-ls__choice rh-ls__pill" data-set onClick={drop} aria-label={`Stop filtering by ${label}`}>
            <span className="rh-ls__pilltext">
              <Secret>{label}</Secret>
            </span>
            <Icon name="close" size={14} />
          </button>
        ))}
        {filtered && (
          <button type="button" className="rh-ls__clear" onClick={() => setF(NONE)}>
            Clear filters
          </button>
        )}
      </div>

      {!settings.music && d.total > 0 && <MusicOff onSaved={onSaved} inline />}
      {!settings.music && d.total === 0 && !filtered && <MusicOff onSaved={onSaved} />}

      {poll.error && <p className="notice">Couldn't apply these filters: {poll.error.message}</p>}

      {d.now && (
        <div className="rh-ls__strip-now">
          <NowPlaying play={d.now} />
          <Latest today={localDay(d.now.end)} plays={d.plays.filter((p) => p.start < d.now!.start).slice(0, 4)} onPick={pickArtist} />
        </div>
      )}

      {d.total === 0 && !filtered ? (
        settings.music && (
          <p className="sheet__empty">
            Nothing played {days === 1 ? 'today' : `in the last ${days} days`}. Tracks show here once Spotify, YouTube or another player plays while the
            desktop app is running.
          </p>
        )
      ) : (
        <>
          {d.total === 0 && (
            <p className="rh-ls__none">
              Nothing you listened to matches these filters.
              <button type="button" className="chip" onClick={() => setF(NONE)}>
                Clear filters
              </button>
            </p>
          )}
          <Lead d={d} days={days} f={f} onHour={(h) => set({ hours: sameHours(f.hours, [h]) ? null : [h] })} onDay={(day) => set({ day: f.day === day ? '' : day })} />

          {d.partial && (
            <p className="rh-edit__hint">
              Before {dayWord(localDay(d.cutoff))}, Rhythm keeps only hourly totals, which don't say which artist played where:{' '}
              {f.artist ? 'an artist is counted' : "a source's artists are counted"} from then on.
            </p>
          )}

          <div className="rh-ls__tabs">
            <nav className="seg seg--tabs rh-ls__subtabs" aria-label="What you listened to">
              {SUBS.map(([id, label]) => (
                <a key={id} className="seg__btn" href={id ? `#/m/rhythm/listening/${id}` : '#/m/rhythm/listening'} aria-current={id === view ? 'page' : undefined}>
                  {label}
                  <span className="rh-ls__count">{id === '' ? d.artist_count : id === 'tracks' ? d.track_count : d.play_count}</span>
                </a>
              ))}
            </nav>
            <div className="rh-ls__tools">
              {view === '' && <Choice label="Sort artists by" options={ARTIST_SORTS} value={artistSort} onPick={setArtistSort} plain />}
              {view === 'tracks' && <Choice label="Sort tracks by" options={TRACK_SORTS} value={trackSort} onPick={setTrackSort} plain />}
              {view !== 'history' && <LayoutSwitch value={layout} onPick={setLayout} />}
              <label className="rh-ls__find">
                <span className="sr-only">Find</span>
                <Icon name="search" size={16} />
                <input type="search" value={search} placeholder={view === '' ? 'Find an artist' : 'Find a track or an artist'} onChange={(e) => setSearch(e.target.value)} />
              </label>
            </div>
          </div>

          {d.cutoff > d.start && view !== '' && (
            <p className="rh-edit__hint">
              Tracks and plays go back to {dayWord(localDay(d.cutoff))}: older days keep only where it played and the artists, by the hour.
            </p>
          )}

          {view === '' && (
            <Artists key={`${days}|${q}|${artistSort}`} rows={sortArtists(d.artists.filter((a) => has(q, a.name)), artistSort)} total={d.total} onPick={pickArtist} layout={layout} />
          )}
          {view === 'tracks' && (
            <Tracks
              key={`${days}|${q}|${trackSort}`}
              rows={sortTracks(d.tracks.filter((t) => has(q, t.title, t.artist, t.source)), trackSort)}
              total={d.total}
              onPick={pickArtist}
              layout={layout}
            />
          )}
          {view === 'history' && <History key={`${days}|${q}`} plays={d.plays.filter((p) => has(q, p.title, p.artist, p.source))} more={d.play_count - d.plays.length} onPick={pickArtist} />}
        </>
      )}
    </div>
  )
}

function sortArtists(rows: Artist[], by: ArtistSort) {
  return by === 'minutes' ? rows : [...rows].sort((a, b) => b[by] - a[by] || b.minutes - a.minutes)
}

function sortTracks(rows: Track[], by: TrackSort) {
  return by === 'minutes' ? rows : [...rows].sort((a, b) => b[by] - a[by] || b.minutes - a.minutes)
}

/** A pill well of options, the pressed one the graphite key; `label` names the group for screen readers. */
function Seg<T extends string | number>({ label, options, value, onPick }: { label: string; options: [T, string][]; value: T | null; onPick: (v: T) => void }) {
  return (
    <div className="seg rh-ls__seg" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" className="seg__btn" aria-pressed={value === v} onClick={() => onPick(v)}>
          {text}
        </button>
      ))}
    </div>
  )
}

/** A pill that drops a menu: quiet on its first option (no filter), the graphite key once it filters. `plain` never turns
    graphite, for a sort, which hides nothing. */
function Choice<T extends string>({ label, options, value, onPick, plain }: { label: string; options: [T, string][]; value: T; onPick: (v: T) => void; plain?: boolean }) {
  return (
    <label className="rh-ls__choice" data-set={(!plain && value !== options[0][0]) || undefined}>
      <span className="sr-only">{label}</span>
      <select value={value} onChange={(e) => onPick(e.target.value as T)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
      <Icon name="chevron" size={14} />
    </label>
  )
}

const LAYOUTS: [Layout, string, 'tiles' | 'rows'][] = [
  ['grid', 'Show as a grid', 'tiles'],
  ['list', 'Show as a list', 'rows'],
]

function LayoutSwitch({ value, onPick }: { value: Layout; onPick: (l: Layout) => void }) {
  return (
    <div className="seg rh-ls__seg rh-ls__seg--small rh-ls__layout" role="group" aria-label="Layout">
      {LAYOUTS.map(([v, label, icon]) => (
        <button key={v} type="button" className="seg__btn" aria-pressed={value === v} aria-label={label} title={label} onClick={() => onPick(v)}>
          <Icon name={icon} size={16} />
        </button>
      ))}
    </div>
  )
}

/** The reading: the minutes at display size with what they mean, a few figures, where it played; beside it the days, then the clock. */
function Lead({ d, days, f, onHour, onDay }: { d: Listening; days: number; f: Filters; onHour: (h: number) => void; onDay: (day: string) => void }) {
  const heard = d.by_day.filter((x) => x.minutes > 0).length
  const most = d.tracks.reduce<Track | null>((a, t) => (!a || t.plays > a.plays ? t : a), null)
  const repeat = most && most.plays > 1 ? most : null
  const longest = d.longest && d.longest.minutes >= 10 ? d.longest : null
  const when = f.day ? dayWord(f.day, true) : days === 1 ? 'Today' : `Last ${days} days`
  return (
    <section className={`rh-ls__lead${days > 1 ? ' rh-ls__lead--days' : ''}`} aria-label="The span in figures">
      <div className="rh-ls__reading">
        <div className="rh-ls__sum">
          <h3 className="rhythm__h">{when}</h3>
          <p className="rh-ls__value">{hm(d.total)}</p>
          <p className="rh-ls__context">
            {days > 1 && !f.day ? (
              <>
                {hm(Math.round(d.total / Math.max(1, heard)))} a day you listened, on {heard} of {days} days
              </>
            ) : (
              <>{share(d.total, 24 * 60)} of the day</>
            )}
          </p>
        </div>
        {(longest || repeat) && (
          <dl className="rh-ls__facts">
            {longest && (
              <div>
                <dt>Longest stretch</dt>
                <dd>{hm(longest.minutes)}</dd>
                <dd className="rh-ls__sub">
                  {days > 1 && !f.day ? `${dayWord(localDay(longest.start))}, ` : ''}
                  {clock(longest.start)} to {clock(longest.end)}
                </dd>
              </div>
            )}
            {repeat && (
              <div>
                <dt>On repeat</dt>
                <dd title={repeat.title}>
                  <Secret>{repeat.title}</Secret>
                </dd>
                <dd className="rh-ls__sub">{repeat.plays} plays</dd>
              </div>
            )}
          </dl>
        )}
        {!f.source && Object.keys(d.sources).length > 1 && <Mix title="Where it played" rows={Object.entries(d.sources).map(([k, n]) => [k, n, 'rh-music'])} ramp />}
      </div>
      {days > 1 && <DayStrip days={d.by_day} picked={f.day} onPick={onDay} />}
      <HourClock hours={d.by_hour} picked={f.hours} onPick={onHour} />
    </section>
  )
}

/** A 24-hour dial: midnight at the top, noon at the foot, a segment per hour as long as its minutes. A segment is a key
    that picks its hour; the face's middle reads the busiest hour, or the picked one. */
function HourClock({ hours, picked, onPick }: { hours: number[]; picked: number[] | null; onPick: (h: number) => void }) {
  const top = Math.max(1, ...hours)
  const busiest = hours.indexOf(Math.max(...hours))
  const R0 = 42
  const R1 = 80
  const at = (h: number, r: number) => {
    const a = (h / 24) * 2 * Math.PI - Math.PI / 2
    return `${(100 + r * Math.cos(a)).toFixed(2)} ${(100 + r * Math.sin(a)).toFixed(2)}`
  }
  const sector = (h: number, r: number) => {
    const a = h + 0.16
    const b = h + 0.84
    return `M${at(a, R0)} L${at(a, r)} A${r} ${r} 0 0 1 ${at(b, r)} L${at(b, R0)} A${R0} ${R0} 0 0 0 ${at(a, R0)}Z`
  }
  const one = picked?.length === 1 ? picked[0] : null
  const focus = one ?? busiest
  const total = picked ? picked.reduce((a, h) => a + hours[h], 0) : 0
  return (
    <section className="rh-ls__clock">
      <h3 className="rhythm__h">Hour of the day</h3>
      <div className="rh-ls__face">
        <svg viewBox="0 0 200 200" role="group" aria-label="Minutes by hour of the day: pick an hour to see only it">
          {hours.map((_, h) => (
            <path key={h} className={`rh-ls__clocktick${h % 6 ? '' : ' rh-ls__clocktick--major'}`} d={`M${at(h, R1 + 3)} L${at(h, h % 6 ? R1 + 5 : R1 + 7)}`} />
          ))}
          {[0, 6, 12, 18].map((h) => {
            const [x, y] = at(h, 93).split(' ')
            return (
              <text key={h} x={x} y={y} className="rh-ls__clocknum" textAnchor="middle" dominantBaseline="central">
                {h}
              </text>
            )
          })}
          {hours.map((n, h) => {
            const on = !picked || picked.includes(h)
            const label = `${hourWord(h)} to ${hourWord((h + 1) % 24)}: ${n ? hm(n) : 'nothing'}`
            return (
              <g
                key={h}
                className={`rh-ls__hour${on ? '' : ' rh-ls__hour--off'}${one === h ? ' rh-ls__hour--picked' : ''}`}
                role="button"
                tabIndex={0}
                aria-pressed={one === h}
                aria-label={label}
                onClick={() => onPick(h)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onPick(h)
                  }
                }}
              >
                <title>{label}</title>
                <path className="rh-ls__hourtrack" d={sector(h, R1)} />
                {n > 0 && <path className="rh-ls__hourval" d={sector(h, R0 + Math.max(3, Math.sqrt(n / top) * (R1 - R0)))} />}
              </g>
            )
          })}
        </svg>
        <div className="rh-ls__clockmid" aria-hidden="true">
          {picked && one === null ? (
            <>
              <span className="rh-ls__clockval">{hm(total)}</span>
              <span className="rh-ls__clockcap">{partOf(picked)?.[1].toLowerCase() ?? 'these hours'}</span>
            </>
          ) : (
            <>
              <span className="rh-ls__clockval">{String(focus).padStart(2, '0')}h</span>
              <span className="rh-ls__clockcap">{one !== null ? hm(hours[focus]) : 'busiest hour'}</span>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

/** A column a day, oldest at the left, weekends on a band; a column is a key that picks its day. */
function DayStrip({ days, picked, onPick }: { days: { day: string; minutes: number }[]; picked: string; onPick: (day: string) => void }) {
  const top = Math.max(1, ...days.map((x) => x.minutes))
  const n = days.length
  const weekday = (day: string) => new Date(`${day}T12:00:00`).getDay()
  const tick = (day: string, i: number) => {
    if (n <= 14) return true
    if (n <= 31) return weekday(day) === 1 || i === 0
    // The first day names its month only where the next month's word leaves it room.
    return day.endsWith('-01') || (i === 0 && Number(day.slice(8)) <= 10)
  }
  const tickWord = (day: string) =>
    new Date(`${day}T12:00:00`).toLocaleDateString([], n <= 14 ? { weekday: 'short', day: 'numeric' } : n <= 31 ? { day: 'numeric', month: 'short' } : { month: 'short' })
  return (
    <section className="rh-ls__days">
      <div className="rhythm__sechead">
        <h3 className="rhythm__h">By day</h3>
        <span className="rh-ls__scale">top {hm(top)}</span>
      </div>
      <div className="rh-ls__strip" style={{ '--n': n } as CSSProperties} data-dense={n > 31 || undefined} data-few={n <= 14 || undefined}>
        {days.map((x) => {
          const end = weekday(x.day) === 0 || weekday(x.day) === 6
          return (
            <button
              key={x.day}
              type="button"
              className={`rh-ls__daycol${end ? ' rh-ls__daycol--end' : ''}`}
              aria-pressed={picked === x.day}
              aria-label={`${dayWord(x.day, true)}: ${x.minutes ? hm(x.minutes) : 'nothing'}`}
              title={`${dayWord(x.day)}: ${hm(x.minutes)}`}
              disabled={!x.minutes && picked !== x.day}
              onClick={() => onPick(x.day)}
            >
              {x.minutes > 0 && <i style={{ height: `${Math.max(3, (x.minutes / top) * 100)}%` }} />}
            </button>
          )
        })}
      </div>
      <div className="rh-ls__ticks" style={{ '--n': n } as CSSProperties} aria-hidden="true">
        {days.map((x, i) =>
          tick(x.day, i) ? (
            <span key={x.day} style={{ gridColumnStart: i + 1 }} data-picked={picked === x.day || undefined}>
              {tickWord(x.day)}
            </span>
          ) : null,
        )}
      </div>
    </section>
  )
}

function NowPlaying({ play }: { play: Play }) {
  return (
    <section className="rh-ls__now" aria-label="Playing now">
      <span className="rh-ls__window" aria-hidden="true">
        {/* Only this plain box turns, on its own compositor layer: the page never repaints while it spins. */}
        <span className="rh-ls__record">
          <svg viewBox="0 0 40 40">
            <circle cx="20" cy="20" r="18" className="rh-ls__vinyl" />
            {[15.5, 13, 10.5].map((r) => (
              <circle key={r} cx="20" cy="20" r={r} className="rh-ls__groove" />
            ))}
            <circle cx="20" cy="20" r="6.5" className="rh-ls__label" />
            <rect x="19.4" y="14.6" width="1.2" height="3" rx="0.6" className="rh-ls__spindle" />
            <circle cx="20" cy="20" r="1.2" className="rh-ls__spindle" />
          </svg>
        </span>
        {/* The light catches the record from one side, so the sheen holds still. */}
        <svg className="rh-ls__glint" viewBox="0 0 40 40">
          <path d="M20 4.5 A15.5 15.5 0 0 1 33.4 12.2" className="rh-ls__sheen" />
        </svg>
      </span>
      <span className="rh-ls__nowtext">
        <span className="rh-ls__nowhead">
          <span className="rh-ls__light" />
          Playing now on {play.source}
        </span>
        <strong title={play.title}>
          <Secret>{play.title || play.source}</Secret>
        </strong>
        <span className="rh-ls__sub">
          {play.artist && (
            <>
              <Secret>{play.artist}</Secret> ·{' '}
            </>
          )}
          since {clock(play.start)}
        </span>
      </span>
    </section>
  )
}

/** The plays before the one that plays now, beside it where there is room. */
function Latest({ today, plays, onPick }: { today: string; plays: Play[]; onPick: (artist: string) => void }) {
  if (!plays.length) return null
  return (
    <section className="rh-ls__latest">
      <h3 className="rh-ls__nowhead">Played before</h3>
      <ol>
        {plays.map((p) => {
          const day = localDay(p.start)
          return (
            <li key={p.start}>
              <strong title={p.title}>
                <Secret>{p.title || p.source}</Secret>
              </strong>
              <span className="rh-ls__sub">
                <span>
                  {day !== today && `${dayWord(day)}, `}
                  {clock(p.start)}
                  {p.artist && ' ·'}
                </span>
                {p.artist && (
                  <button type="button" className="rh-ls__link" onClick={() => onPick(p.artist)} title={`Only ${p.artist}`}>
                    <Secret>{p.artist}</Secret>
                  </button>
                )}
              </span>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function useMore<T>(rows: T[]) {
  const [shown, setShown] = useState(PAGE)
  const more = rows.length - shown
  const foot =
    more > 0 ? (
      <button className="btn btn--quiet rh-ls__more" type="button" onClick={() => setShown(shown + PAGE * 2)}>
        Show {Math.min(more, PAGE * 2)} more of {more}
      </button>
    ) : null
  return [rows.slice(0, shown), foot] as const
}

function Artists({ rows, total, onPick, layout }: { rows: Artist[]; total: number; onPick: (name: string) => void; layout: Layout }) {
  const [shown, foot] = useMore(rows)
  if (!rows.length) return <p className="sheet__empty">No artist by that name.</p>
  const facts = (a: Artist) =>
    a.plays > 0 && (
      <span className="rh-ls__sub">
        {plural(a.tracks, 'track')} · {plural(a.plays, 'play')}
        {a.last !== null && <> · last {dayWord(localDay(a.last))}</>}
      </span>
    )
  const meter = (a: Artist) => (
    <span className="rh-ls__meter" aria-hidden="true">
      <i className="rh-music" style={{ width: `${(a.minutes / Math.max(1, total)) * 100}%` }} />
    </span>
  )
  if (layout === 'grid')
    return (
      <>
        <ol className="rh-ls__tiles">
          {shown.map((a, i) => (
            <li key={a.name} className={i === 0 ? 'rh-ls__tilecell--lead' : undefined}>
              <button type="button" className={`rh-ls__tile${i === 0 ? ' rh-ls__tile--lead' : ''}`} onClick={() => onPick(a.name)} title={`Only ${a.name}`}>
                <span className="rh-ls__tilehead">
                  <span className="rh-ls__rank">{i + 1}</span>
                  <span className="rh-ls__tileval">
                    {hm(a.minutes)} <span className="rh-ls__share">{share(a.minutes, total)}</span>
                  </span>
                </span>
                <span className="rh-ls__name">
                  <span className="rh-ls__title">
                    <Secret>{a.name}</Secret>
                  </span>
                  {facts(a)}
                </span>
                {meter(a)}
              </button>
            </li>
          ))}
        </ol>
        {foot}
      </>
    )
  return (
    <>
      <ol className="rh-ls__list">
        {shown.map((a, i) => (
          <li key={a.name}>
            <button type="button" className={`rh-ls__row${i === 0 ? ' rh-ls__row--lead' : ''}`} onClick={() => onPick(a.name)} title={`Only ${a.name}`}>
              <span className="rh-ls__rank">{i + 1}</span>
              <span className="rh-ls__name">
                <span className="rh-ls__title">
                  <Secret>{a.name}</Secret>
                </span>
                {facts(a)}
              </span>
              {meter(a)}
              <span className="rh-ls__val">
                {hm(a.minutes)}
                <span className="rh-ls__share">{share(a.minutes, total)}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
      {foot}
    </>
  )
}

function Tracks({ rows, total, onPick, layout }: { rows: Track[]; total: number; onPick: (artist: string) => void; layout: Layout }) {
  const [shown, foot] = useMore(rows)
  if (!rows.length) return <p className="sheet__empty">No track by that name.</p>
  const by = (t: Track) =>
    t.artist ? (
      <button type="button" className="rh-ls__link" onClick={() => onPick(t.artist)} title={`Only ${t.artist}`}>
        <Secret>{t.artist}</Secret>
      </button>
    ) : (
      'unknown artist'
    )
  const meter = (t: Track) => (
    <span className="rh-ls__meter" aria-hidden="true">
      <i className="rh-music" style={{ width: `${(t.minutes / Math.max(1, total)) * 100}%` }} />
    </span>
  )
  if (layout === 'grid')
    return (
      <>
        <ol className="rh-ls__tiles">
          {shown.map((t, i) => (
            <li key={`${t.source}|${t.artist}|${t.title}`} className={`rh-ls__tile${i === 0 ? ' rh-ls__tile--lead rh-ls__tilecell--lead' : ''}`}>
              <span className="rh-ls__tilehead">
                <span className="rh-ls__rank">{i + 1}</span>
                <span className="rh-ls__tileval">
                  {hm(t.minutes)} <span className="rh-ls__share">{plural(t.plays, 'play')}</span>
                </span>
              </span>
              <span className="rh-ls__name">
                <span className="rh-ls__title">
                  <Secret>{t.title}</Secret>
                </span>
                <span className="rh-ls__sub">{by(t)}</span>
                <span className="rh-ls__sub rh-ls__fine">
                  {t.source} · last {dayWord(localDay(t.last))}
                </span>
              </span>
              {meter(t)}
            </li>
          ))}
        </ol>
        {foot}
      </>
    )
  return (
    <>
      <ol className="rh-ls__list">
        {shown.map((t, i) => (
          <li key={`${t.source}|${t.artist}|${t.title}`} className={`rh-ls__row${i === 0 ? ' rh-ls__row--lead' : ''}`}>
            <span className="rh-ls__rank">{i + 1}</span>
            <span className="rh-ls__name">
              <span className="rh-ls__title">
                <Secret>{t.title}</Secret>
              </span>
              <span className="rh-ls__sub">
                {by(t)} · {t.source} · last {dayWord(localDay(t.last))}
              </span>
            </span>
            {meter(t)}
            <span className="rh-ls__val">
              {hm(t.minutes)}
              <span className="rh-ls__share">{plural(t.plays, 'play')}</span>
            </span>
          </li>
        ))}
      </ol>
      {foot}
    </>
  )
}

/** The plays, newest first, under a heading per day. */
function History({ plays, more, onPick }: { plays: Play[]; more: number; onPick: (artist: string) => void }) {
  const [shown, foot] = useMore(plays)
  const { on: streaming } = useStreaming()
  const byDay = useMemo(() => {
    const out: [string, Play[]][] = []
    for (const p of shown) {
      const day = localDay(p.start)
      if (out.at(-1)?.[0] !== day) out.push([day, []])
      out.at(-1)![1].push(p)
    }
    return out
  }, [shown])
  if (!plays.length) return <p className="sheet__empty">No play matches.</p>
  return (
    <>
      {byDay.map(([day, ps]) => (
        <section key={day} className="rh-ls__day">
          <h4 className="rhythm__h">
            {dayWord(day, true)}
            <span className="rh-ls__dayval">{hm(ps.reduce((a, p) => a + p.minutes, 0))}</span>
          </h4>
          <ol className="rh-ls__list">
            {ps.map((p) => (
              <li key={p.start} className="rh-ls__row rh-ls__row--play">
                <span className="rh-ls__time">
                  {clock(p.start)} – {clock(p.end)}
                </span>
                <span className="rh-ls__name">
                  <span className="rh-ls__title">
                    <Secret>{p.title || p.source}</Secret>
                  </span>
                  <span className="rh-ls__sub">
                    {p.artist ? (
                      <button type="button" className="rh-ls__link" onClick={() => onPick(p.artist)} title={`Only ${p.artist}`}>
                        <Secret>{p.artist}</Secret>
                      </button>
                    ) : (
                      'unknown artist'
                    )}{' '}
                    · {p.source}
                  </span>
                </span>
                <span className="rh-ls__val">{hm(p.minutes)}</span>
              </li>
            ))}
          </ol>
        </section>
      ))}
      {foot}
      {!foot && more > 0 && <p className="rh-edit__hint">{more} older plays are not listed: pick a shorter span to see them.</p>}
      {streaming && <p className="rh-edit__hint">Streaming: tracks and artists are hidden.</p>}
    </>
  )
}

function MusicOff({ onSaved, inline }: { onSaved: () => Promise<void>; inline?: boolean }) {
  const [busy, setBusy] = useState(false)
  const on = async () => {
    setBusy(true)
    try {
      await api('rhythm/settings', { method: 'PUT', json: { music: true } })
      await onSaved()
      toast({ text: 'What you listen to is recorded from now on' })
    } catch (e) {
      toast({ text: `Couldn't turn it on: ${message(e)}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const button = (
    <button className={inline ? 'chip' : 'btn'} type="button" disabled={busy} onClick={() => void on()}>
      Record what you listen to
    </button>
  )
  if (inline)
    return (
      <p className="rh-ls__off">
        Not recording what plays now. {button}
      </p>
    )
  return (
    <div className="rhythm__off">
      <p className="sheet__lede">
        Rhythm can keep what you listen to: the track or video, its artist or channel, and where it played (Spotify, YouTube, another player), from what
        the player tells the desktop. Then this page shows your artists, your tracks and every play.
      </p>
      <p className="rh-edit__hint">
        Kept by the minute for 30 days, then only the sources and artists, by the hour. Hidden in streaming mode; forgotten at once from Rules and
        settings.
      </p>
      {button}
    </div>
  )
}
