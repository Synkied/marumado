import { useEffect, useRef, useState, type ReactNode } from 'react'
import { clockOf, compass, dayName, daylight, degrees, moonAge, moonLit, moonWords, nextMoon, uvWords, weatherIcon, type Weather, type WeatherDay, type WeatherHour } from '../lib/weather'
import { Icon } from './Icon'
import { Seal, type SealShape } from './Seal'
import './weather.css'

const COL = 52 // one hour's column in the strip, in px
const CURVE = 64 // the temperature curve's height

/** The next 24 hours as a strip: the hour, its temperature on a curve, its sky, and its chance of rain. */
function Hours({ hours }: { hours: WeatherHour[] }) {
  const temps = hours.map((h) => h.temperature).filter((t): t is number => t != null)
  if (!temps.length) return null
  const lo = Math.min(...temps)
  const hi = Math.max(...temps)
  const pad = 18 // room above a dot for its label, below for the dot
  const y = (t: number) => pad + (hi === lo ? 0.5 : 1 - (t - lo) / (hi - lo)) * (CURVE - pad - 8)
  const points = hours.map((h, i) => (h.temperature == null ? null : ([i * COL + COL / 2, y(h.temperature)] as const)))
  const line = points.reduce((d, p, i) => (p ? `${d}${!d || !points[i - 1] ? 'M' : 'L'}${p[0]},${p[1].toFixed(1)}` : d), '')
  const width = hours.length * COL
  // The night as quiet bands behind the strip, one per run of dark hours.
  const nights = hours.reduce<{ from: number; to: number }[]>((runs, h, i) => {
    if (h.day) return runs
    const last = runs[runs.length - 1]
    if (last && last.to === i) last.to = i + 1
    else runs.push({ from: i, to: i + 1 })
    return runs
  }, [])
  return (
    <div className="wx__strip" tabIndex={0} aria-label="Next 24 hours">
      <div className="wx__hours" style={{ width }}>
        {nights.map((r) => (
          <span key={r.from} className="wx__night" style={{ left: r.from * COL, width: (r.to - r.from) * COL }} aria-hidden="true" />
        ))}
        <div className="wx__row">
          {hours.map((h, i) => (
            <span key={h.time} className="wx__cell wx__time">
              {i === 0 ? 'Now' : clockOf(h.time).slice(0, 2)}
            </span>
          ))}
        </div>
        <svg className="wx__curve" width={width} height={CURVE} viewBox={`0 0 ${width} ${CURVE}`} aria-hidden="true">
          <path d={line} />
          {points.map(
            (p, i) =>
              p && (
                <g key={hours[i].time}>
                  <circle cx={p[0]} cy={p[1]} r={i === 0 ? 3.5 : 2.5} className={i === 0 ? 'wx__dot wx__dot--now' : 'wx__dot'} />
                  <text x={p[0]} y={p[1] - 8} textAnchor="middle">
                    {degrees(hours[i].temperature)}
                  </text>
                </g>
              ),
          )}
        </svg>
        <div className="wx__row">
          {hours.map((h) => (
            <span key={h.time} className="wx__cell wx__sky" title={h.words}>
              <Icon name={weatherIcon(h)} size={20} />
            </span>
          ))}
        </div>
        {hours.some((h) => h.rain_chance) && (
          <div className="wx__row wx__rainrow">
            {hours.map((h) => (
              <span key={h.time} className="wx__cell wx__rain" title={`${h.rain_chance ?? 0}% chance of rain`}>
                <span
                  className="wx__rainbar"
                  style={{
                    height: `${Math.max(h.rain_chance ?? 0, 0) * 0.2}px`,
                  }}
                />
                <span className="wx__rainpct">{h.rain_chance ? `${h.rain_chance}%` : ''}</span>
              </span>
            ))}
          </div>
        )}
      </div>
      <ul className="sr-only">
        {hours.map((h) => (
          <li key={h.time}>
            {clockOf(h.time)}: {h.words}, {degrees(h.temperature)}
            {h.rain_chance ? `, ${h.rain_chance}% chance of rain` : ''}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The week: each day's sky, chance of rain, and its low-to-high on one scale for the whole week. */
function Days({ days, current }: { days: WeatherDay[]; current: number | null }) {
  const lows = days.map((d) => d.low).filter((t): t is number => t != null)
  const highs = days.map((d) => d.high).filter((t): t is number => t != null)
  if (!lows.length || !highs.length) return null
  const lo = Math.min(...lows)
  const hi = Math.max(...highs)
  const at = (t: number) => (hi === lo ? 50 : ((t - lo) / (hi - lo)) * 100)
  return (
    <ol className="wx__days">
      {days.map((d, i) => (
        <li key={d.date} className="wx__day">
          <span className="wx__dayname">{dayName(d.date, i)}</span>
          <span className="wx__daysky" title={d.words}>
            <Icon name={weatherIcon({ kind: d.kind, day: true })} size={20} />
          </span>
          <span className="wx__daywords">{d.words}</span>
          <span className="wx__daypct">{d.rain_chance ? `${d.rain_chance}%` : ''}</span>
          <span className="wx__lo">{degrees(d.low)}</span>
          <span className="wx__range" aria-hidden="true">
            {d.low != null && d.high != null && <span className="wx__span" style={{ left: `${at(d.low)}%`, right: `${100 - at(d.high)}%` }} />}
            {i === 0 && current != null && <span className="wx__nowmark" style={{ left: `${Math.min(100, Math.max(0, at(current)))}%` }} />}
          </span>
          <span className="wx__hi">{degrees(d.high)}</span>
        </li>
      ))}
    </ol>
  )
}

/** One reading as a tile, as on home: its name and small dial, the value large, what it means under it. */
function Fact({ label, value, sub, seal, dial }: { label: string; value: string; sub?: string; seal?: SealShape; dial?: ReactNode }) {
  return (
    <div className="wx__fact">
      <dt>{label}</dt>
      <dd className="wx__dial">{dial ?? <Seal seal={seal} off={!seal} />}</dd>
      <dd className="wx__value">{value}</dd>
      {sub && <dd className="wx__sub">{sub}</dd>}
    </div>
  )
}

/** The wind as a compass face: a ring with north marked, and a needle pointing where the wind goes. */
function Compass({ from }: { from: number | null | undefined }) {
  return (
    <svg className="wx__compass" viewBox="0 0 40 40" aria-hidden="true">
      <circle className="wx__compass-ring" cx="20" cy="20" r="15" />
      <path className="wx__compass-north" d="M20 0.5V9.5" />
      {from != null && (
        <g className="wx__needle" style={{ transform: `rotate(${from + 180}deg)` }}>
          <path d="M20 28V12.5M16 16.5l4-4 4 4" />
        </g>
      )}
    </svg>
  )
}

/** The moon as it looks tonight: its dark face, and the lit part bounded by the terminator. Waxing is lit on the
    right in the north; south of the equator the picture is mirrored. */
function Moon({ age, south }: { age: number; south: boolean }) {
  const r = 15
  const lit = moonLit(age)
  const waxing = age < 0.5
  // The terminator is a half-ellipse from pole to pole, as wide as the cosine of the phase.
  const rx = Math.abs(Math.cos(2 * Math.PI * age)) * r
  const bulgesLit = waxing ? age < 0.25 : age > 0.75 // a crescent: the dark side's edge bows into the lit side
  const limb = waxing ? 1 : 0
  const term = waxing === bulgesLit ? 0 : 1
  const d = `M20 ${20 - r}A${r} ${r} 0 0 ${limb} 20 ${20 + r}A${rx.toFixed(2)} ${r} 0 0 ${term} 20 ${20 - r}Z`
  return (
    <svg className="wx__moon" viewBox="0 0 40 40" aria-hidden="true">
      <circle className="wx__moon-dark" cx="20" cy="20" r={r} />
      {lit > 0.01 && <path className="wx__moon-lit" d={d} style={south ? { transform: 'scaleX(-1)' } : undefined} />}
    </svg>
  )
}

/** A moment as a short day in the place's own time zone: `Thu 17`. */
function shortDay(at: number, timeZone?: string) {
  const parts = (zone?: string) => {
    const f = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', timeZone: zone }).formatToParts(new Date(at))
    return `${f.find((p) => p.type === 'weekday')?.value} ${f.find((p) => p.type === 'day')?.value}`
  }
  try {
    return parts(timeZone)
  } catch {
    return parts()
  }
}

const num = (n: number | null | undefined, digits = 0) => (n == null ? '–' : n.toFixed(digits))

/** Minutes into the day of a local time (`2026-12-07T08:29` or `08:29`). */
const minutes = (t: string | null | undefined) => {
  const m = t ? /(\d{2}):(\d{2})/.exec(t.slice(t.indexOf('T') + 1)) : null
  return m ? +m[1] * 60 + +m[2] : null
}

/** A value on a seal's scale from lo to hi, with an optional tick (a peak, a normal). */
const share = (value: number | null | undefined, lo: number, hi: number, tick?: number | null): SealShape | undefined => {
  if (value == null) return undefined
  const at = (v: number) => Math.max(0, Math.min(1, (v - lo) / (hi - lo)))
  return { kind: 'share', value: at(value), limit: tick == null ? undefined : at(tick) }
}

/** Sea-level pressure in words, around the standard 1013 hPa. */
const pressureWords = (p: number | null | undefined) => (p == null ? undefined : p >= 1022 ? 'High, settled' : p <= 1004 ? 'Low, unsettled' : 'Near normal')

/** The weather at the place chosen, in full: now, the next 24 hours and the week. Opened from the top bar's key. */
export function WeatherPanel({ weather, onClose, onSettings }: { weather: Weather; onClose: () => void; onSettings: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  // The moon is the same everywhere at one instant: read it from the clock when the panel opens, not from Open-Meteo.
  const [at] = useState(() => Date.now())
  useEffect(() => {
    dialog.current?.showModal()
    // Focus on the panel itself, not its first key: nothing is lit until the keyboard moves.
    dialog.current?.focus()
  }, [])

  const { place, now: n, error } = weather
  if (!place || !n) return null
  const unit = place.unit === 'f' ? 'F' : 'C'
  const units = n.units ?? {
    wind: place.unit === 'f' ? 'mph' : 'km/h',
    precipitation: place.unit === 'f' ? 'in' : 'mm',
  }
  const today = n.days?.[0]
  const rise = n.sunrise ?? today?.sunrise
  const set = n.sunset ?? today?.sunset
  // The day so far, from sunrise to sunset, on the sun's seal.
  const [riseAt, setAt, nowAt] = [minutes(rise), minutes(set), minutes(n.time)]
  const sun = riseAt != null && setAt != null && nowAt != null && setAt > riseAt ? share(nowAt, riseAt, setAt) : undefined
  const age = moonAge(at)
  // The next full or new moon; while at one, the one after it.
  const soon = nextMoon(at)
  const next = soon.words === moonWords(age) ? nextMoon(soon.at + 1) : soon

  return (
    <dialog
      ref={dialog}
      className="wx"
      tabIndex={-1}
      aria-labelledby="wx-title"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => e.target === dialog.current && onClose()}
    >
      <header className="wx__head">
        <div className="wx__where">
          <h2 id="wx-title" className="wx__place">
            {place.name}
          </h2>
          <p className="wx__line">
            {[place.region, place.country].filter(Boolean).join(', ')}
            {n.time && ` · as of ${clockOf(n.time)} there`}
          </p>
        </div>
        <button className="tool" type="button" onClick={onSettings} title="Theme and place">
          <Icon name="sliders" size={18} />
          <span className="sr-only">Theme and place</span>
        </button>
        <button className="tool" type="button" onClick={onClose} aria-label="Close">
          <Icon name="close" size={18} />
        </button>
      </header>

      <div className="wx__body">
        {error && <p className="wx__stale signal-text">Not updated: Open-Meteo didn't answer. This is the last reading.</p>}

        <section className="wx__now" aria-label="Now">
          <Icon name={weatherIcon(n)} size={56} className="wx__bigsky" />
          <div className="wx__reading">
            <span className="wx__temp">
              {degrees(n.temperature)}
              <span className="wx__unit">{unit}</span>
            </span>
            <span className="wx__words">{n.words}</span>
          </div>
          <dl className="wx__brief">
            <div>
              <dt>Feels like</dt>
              <dd>{degrees(n.feels_like)}</dd>
            </div>
            <div>
              <dt>High</dt>
              <dd>{degrees(n.high)}</dd>
            </div>
            <div>
              <dt>Low</dt>
              <dd>{degrees(n.low)}</dd>
            </div>
          </dl>
        </section>

        <dl className="wx__facts">
          <Fact
            label="Wind"
            value={`${num(n.wind)} ${units.wind}`}
            sub={[compass(n.wind_direction) && `from ${compass(n.wind_direction)}`, n.gusts != null ? `gusts ${num(n.gusts)}` : ''].filter(Boolean).join(' · ')}
            dial={<Compass from={n.wind_direction} />}
          />
          <Fact label="Humidity" value={n.humidity != null ? `${num(n.humidity)}%` : '–'} sub={n.cloud_cover != null ? `${num(n.cloud_cover)}% cloud cover` : undefined} seal={share(n.humidity, 0, 100)} />
          <Fact
            label="Rain today"
            value={n.rain_chance != null ? `${n.rain_chance}%` : '–'}
            sub={today?.precipitation != null ? `${num(today.precipitation, units.precipitation === 'in' ? 2 : 1)} ${units.precipitation} expected` : undefined}
            seal={share(n.rain_chance, 0, 100)}
          />
          <Fact
            label="UV index"
            value={num(n.uv)}
            sub={[uvWords(n.uv), today?.uv_max != null ? `peak ${num(today.uv_max)}` : ''].filter(Boolean).join(' · ')}
            seal={share(n.uv, 0, 11, today?.uv_max != null && n.uv != null && today.uv_max > n.uv ? today.uv_max : null)}
          />
          <Fact label="Pressure" value={n.pressure != null ? `${num(n.pressure)} hPa` : '–'} sub={pressureWords(n.pressure)} seal={share(n.pressure, 970, 1050, 1013)} />
          <Fact label="Sun" value={`${clockOf(rise)}–${clockOf(set)}`} sub={daylight(rise, set) ? `${daylight(rise, set)} of daylight` : undefined} seal={sun} />
          <Fact
            label="Moon"
            value={moonWords(age)}
            sub={`${Math.round(moonLit(age) * 100)}% lit · ${next.words.toLowerCase()} ${shortDay(next.at, n.timezone)}`}
            dial={<Moon age={age} south={place.latitude < 0} />}
          />
        </dl>

        {!!n.hours?.length && (
          <section className="wx__section" aria-labelledby="wx-hours">
            <h3 className="wx__label" id="wx-hours">
              Next 24 hours
            </h3>
            <Hours hours={n.hours} />
          </section>
        )}

        {!!n.days?.length && (
          <section className="wx__section" aria-labelledby="wx-days">
            <h3 className="wx__label" id="wx-days">
              Next {n.days.length} days
            </h3>
            <Days days={n.days} current={n.temperature} />
          </section>
        )}

        <p className="wx__fine">
          From Open-Meteo, at most 10 minutes old. Times are the place's own
          {n.timezone ? ` (${n.timezone})` : ''}.
        </p>
      </div>
    </dialog>
  )
}
