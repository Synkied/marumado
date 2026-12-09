import { useMemo, useState } from 'react'
import { api } from '../lib/api'
import { Secret, useStreaming } from '../lib/streaming'
import { toast } from '../lib/toast'
import { usePoll } from '../lib/usePoll'
import { Breakdown } from './rhythm'
import { clock, hm, message, TZ, type Settings } from './rhythmUtil'

/* Rhythm's Listening tab: what you listened to over a span (GET rhythm/music, backend core/rhythm.py `listening`), on
   a page of its own: what plays now, the span's figures and days, then its artists, tracks and plays as tabs. */

type Play = { start: number; end: number; minutes: number; title: string; artist: string; source: string }
type Track = { title: string; artist: string; source: string; minutes: number; plays: number; last: number }
type Listening = {
  days: number
  start: number
  end: number
  cutoff: number
  total: number
  sources: Record<string, number>
  artists: { name: string; minutes: number }[]
  artist_count: number
  tracks: Track[]
  track_count: number
  by_day: { day: string; minutes: number; sources: Record<string, number> }[]
  by_hour: number[]
  plays: Play[]
  play_count: number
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

const dayWord = (day: string, long = false) =>
  new Date(`${day}T12:00:00`).toLocaleDateString([], long ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'short', day: 'numeric', month: 'short' })
const localDay = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const has = (q: string, ...texts: string[]) => !q || texts.some((t) => t.toLowerCase().includes(q))

export function ListeningView({ settings, sub, onSaved }: { settings: Settings; sub: string; onSaved: () => Promise<void> }) {
  const [days, setDaysState] = useState(() => {
    const kept = Number(localStorage.getItem(SPAN_KEY))
    return SPANS.some(([n]) => n === kept) ? kept : 7
  })
  const setDays = (n: number) => {
    setDaysState(n)
    localStorage.setItem(SPAN_KEY, String(n))
  }
  const poll = usePoll<Listening>(`rhythm/music?days=${days}&tz=${TZ}`, 60_000)
  const d = poll.data
  const view: Sub = SUBS.some(([id]) => id === sub) ? (sub as Sub) : ''
  const [query, setQuery] = useState('')

  if (!d) return <div className="sheet__empty">{poll.error ? `Couldn't read what you listened to: ${poll.error.message}` : 'Reading what you listened to…'}</div>

  const q = query.trim().toLowerCase()
  const heard = d.by_day.filter((x) => x.minutes > 0).length
  const tracksSince = d.cutoff > d.start ? d.cutoff : null

  return (
    <div className="rh-ls">
      <div className="rh-ls__bar">
        <div className="seg" role="group" aria-label="Over the last">
          {SPANS.map(([n, label]) => (
            <button key={n} type="button" className="seg__btn" aria-pressed={days === n} onClick={() => setDays(n)}>
              {label}
            </button>
          ))}
        </div>
        {!settings.music && d.total > 0 && <MusicOff onSaved={onSaved} inline />}
      </div>

      {!settings.music && d.total === 0 && <MusicOff onSaved={onSaved} />}

      {d.now && <NowPlaying play={d.now} />}

      {d.total === 0 ? (
        settings.music && <p className="sheet__empty">
          Nothing played {days === 1 ? 'today' : `in the last ${days} days`}
          . Tracks show here once Spotify, YouTube or another player plays while the desktop app is running.
        </p>
      ) : (
        <>
          <dl className="rhythm__figures">
            <div>
              <dt>Listened</dt>
              <dd>{hm(d.total)}</dd>
            </div>
            {days > 1 && (
              <div>
                <dt>A day you listened</dt>
                <dd>
                  {hm(Math.round(d.total / Math.max(1, heard)))} · {heard} of {days} days
                </dd>
              </div>
            )}
            <div>
              <dt>Artists</dt>
              <dd>{d.artist_count}</dd>
            </div>
            <div>
              <dt>Tracks</dt>
              <dd>{d.track_count}</dd>
            </div>
            <div>
              <dt>Plays</dt>
              <dd>{d.play_count}</dd>
            </div>
          </dl>

          <div className="rh-ls__charts">
            {days > 1 ? (
              <Columns
                title="By day"
                bars={d.by_day.map((x) => ({ key: x.day, n: x.minutes, tip: `${dayWord(x.day)}: ${hm(x.minutes)}` }))}
                ends={[dayWord(d.by_day[0].day), dayWord(d.by_day[d.by_day.length - 1].day)]}
              />
            ) : null}
            <Columns
              title={days > 1 ? 'By hour of the day' : 'By hour'}
              bars={d.by_hour.map((n, h) => ({ key: String(h), n, tip: `${h}h: ${hm(n)}` }))}
              ends={['0h', '12h', '23h']}
            />
            <Breakdown title="Where it played" rows={Object.entries(d.sources).map(([k, n]) => [k, n, 'rh-music'])} />
          </div>

          <div className="rh-ls__tabs">
            <nav className="seg seg--tabs rh-ls__subtabs" aria-label="What you listened to">
              {SUBS.map(([id, label]) => (
                <a key={id} className="seg__btn" href={id ? `#/m/rhythm/listening/${id}` : '#/m/rhythm/listening'} aria-current={id === view ? 'page' : undefined}>
                  {label}
                  <span className="rh-ls__count">{id === '' ? d.artist_count : id === 'tracks' ? d.track_count : d.play_count}</span>
                </a>
              ))}
            </nav>
            <label className="rh-ls__find">
              <span className="sr-only">Find</span>
              <input type="search" value={query} placeholder={view === '' ? 'Find an artist' : 'Find a track or an artist'} onChange={(e) => setQuery(e.target.value)} />
            </label>
          </div>

          {tracksSince && view !== '' && (
            <p className="rh-edit__hint">
              Tracks and plays go back to {dayWord(localDay(tracksSince))}: older days keep only where it played and the artists, by the hour.
            </p>
          )}

          {view === '' && (
            <Artists
              key={`${days}|${q}`}
              rows={d.artists.filter((a) => has(q, a.name))}
              onPick={(name) => {
                setQuery(name)
                window.location.hash = '#/m/rhythm/listening/tracks'
              }}
            />
          )}
          {view === 'tracks' && <Tracks key={`${days}|${q}`} rows={d.tracks.filter((t) => has(q, t.title, t.artist, t.source))} onPick={setQuery} />}
          {view === 'history' && <History key={`${days}|${q}`} plays={d.plays.filter((p) => has(q, p.title, p.artist, p.source))} more={d.play_count - d.plays.length} />}
        </>
      )}
    </div>
  )
}

function NowPlaying({ play }: { play: Play }) {
  return (
    <section className="rh-ls__now" aria-label="Playing now">
      <span className="rh-ls__eq" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="rh-ls__nowtext">
        <span className="rhythm__h">Playing now · {play.source}</span>
        <strong>
          <Secret>{play.title || play.source}</Secret>
        </strong>
        {play.artist && (
          <span className="rh-ls__sub">
            <Secret>{play.artist}</Secret>
          </span>
        )}
      </span>
      <span className="rh-ls__nowlen">since {clock(play.start)}</span>
    </section>
  )
}

/** Columns for a span's minutes: a bar per day or per hour, the largest full height. */
function Columns({ title, bars, ends }: { title: string; bars: { key: string; n: number; tip: string }[]; ends: string[] }) {
  const top = Math.max(1, ...bars.map((b) => b.n))
  return (
    <section className="rhythm__section rh-ls__chart">
      <h3 className="rhythm__h">{title}</h3>
      <div className="rh-ls__cols" role="img" aria-label={`${title}: ${bars.filter((b) => b.n).map((b) => b.tip).join(', ') || 'nothing'}`}>
        {bars.map((b) => (
          <span key={b.key} title={b.tip}>
            <i className="rh-music" style={{ height: `${(b.n / top) * 100}%` }} />
          </span>
        ))}
      </div>
      <div className="rh-ls__ends" aria-hidden="true">
        {ends.map((e) => (
          <span key={e}>{e}</span>
        ))}
      </div>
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

function Artists({ rows, onPick }: { rows: { name: string; minutes: number }[]; onPick: (name: string) => void }) {
  const [shown, foot] = useMore(rows)
  const top = Math.max(1, ...rows.map((r) => r.minutes))
  if (!rows.length) return <p className="sheet__empty">No artist by that name.</p>
  return (
    <>
      <ol className="rh-ls__list">
        {shown.map((a, i) => (
          <li key={a.name}>
            <button type="button" className="rh-ls__row" onClick={() => onPick(a.name)} title={`${a.name}'s tracks`}>
              <span className="rh-ls__rank">{i + 1}</span>
              <span className="rh-ls__name">
                <Secret>{a.name}</Secret>
              </span>
              <span className="rhythm__bar rh-ls__meter">
                <i className="rh-music" style={{ width: `${(a.minutes / top) * 100}%` }} />
              </span>
              <span className="rh-ls__val">{hm(a.minutes)}</span>
            </button>
          </li>
        ))}
      </ol>
      {foot}
    </>
  )
}

function Tracks({ rows, onPick }: { rows: Track[]; onPick: (artist: string) => void }) {
  const [shown, foot] = useMore(rows)
  const top = Math.max(1, ...rows.map((r) => r.minutes))
  if (!rows.length) return <p className="sheet__empty">No track by that name.</p>
  return (
    <>
      <ol className="rh-ls__list">
        {shown.map((t, i) => (
          <li key={`${t.source}|${t.artist}|${t.title}`} className="rh-ls__row">
            <span className="rh-ls__rank">{i + 1}</span>
            <span className="rh-ls__name">
              <Secret>{t.title}</Secret>
              <span className="rh-ls__sub">
                {t.artist ? (
                  <button type="button" className="rh-ls__link" onClick={() => onPick(t.artist)}>
                    <Secret>{t.artist}</Secret>
                  </button>
                ) : (
                  'unknown artist'
                )}{' '}
                · {t.source} · last {dayWord(localDay(t.last))}
              </span>
            </span>
            <span className="rhythm__bar rh-ls__meter">
              <i className="rh-music" style={{ width: `${(t.minutes / top) * 100}%` }} />
            </span>
            <span className="rh-ls__val">
              {hm(t.minutes)}
              <span className="rh-ls__sub">
                {t.plays} play{t.plays > 1 ? 's' : ''}
              </span>
            </span>
          </li>
        ))}
      </ol>
      {foot}
    </>
  )
}

/** The plays, newest first, under a heading per day. */
function History({ plays, more }: { plays: Play[]; more: number }) {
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
                  <Secret>{p.title || p.source}</Secret>
                  <span className="rh-ls__sub">
                    <Secret>{p.artist || 'unknown artist'}</Secret> · {p.source}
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
