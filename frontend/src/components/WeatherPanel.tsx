import { useEffect, useRef, type ReactNode } from 'react'
import { clockOf, compass, dayName, daylight, degrees, uvWords, weatherIcon, type Weather, type WeatherDay, type WeatherHour } from '../lib/weather'
import { Icon } from './Icon'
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
  return (
    <div className="wx__strip" tabIndex={0} aria-label="Next 24 hours">
      <div className="wx__hours" style={{ width }}>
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

function Fact({ label, value, sub, children }: { label: string; value: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="wx__fact">
      <dt>{label}</dt>
      <dd>
        <span className="wx__value">
          {children}
          {value}
        </span>
        {sub && <span className="wx__sub">{sub}</span>}
      </dd>
    </div>
  )
}

const num = (n: number | null | undefined, digits = 0) => (n == null ? '–' : n.toFixed(digits))

/** The weather at the place chosen, in full: now, the next 24 hours and the week. Opened from the top bar's key. */
export function WeatherPanel({ weather, onClose, onSettings }: { weather: Weather; onClose: () => void; onSettings: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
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
          >
            {n.wind_direction != null && (
              // The arrow points where the wind goes: away from where it comes from.
              <span className="wx__wind" style={{ transform: `rotate(${n.wind_direction + 90}deg)` }} aria-hidden="true">
                <Icon name="arrow" size={16} />
              </span>
            )}
          </Fact>
          <Fact label="Humidity" value={n.humidity != null ? `${num(n.humidity)}%` : '–'} sub={n.cloud_cover != null ? `${num(n.cloud_cover)}% cloud cover` : undefined} />
          <Fact
            label="Rain today"
            value={n.rain_chance != null ? `${n.rain_chance}%` : '–'}
            sub={today?.precipitation != null ? `${num(today.precipitation, units.precipitation === 'in' ? 2 : 1)} ${units.precipitation} expected` : undefined}
          />
          <Fact label="UV index" value={num(n.uv)} sub={[uvWords(n.uv), today?.uv_max != null ? `peak ${num(today.uv_max)}` : ''].filter(Boolean).join(' · ')} />
          <Fact label="Pressure" value={n.pressure != null ? `${num(n.pressure)} hPa` : '–'} />
          <Fact label="Sun" value={`${clockOf(rise)} – ${clockOf(set)}`} sub={daylight(rise, set) ? `${daylight(rise, set)} of daylight` : undefined} />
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
