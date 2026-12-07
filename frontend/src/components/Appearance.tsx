import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import { setTheme, THEMES, useTheme } from '../lib/theme'
import { placeLine, weatherIcon, degrees, weatherLine, type Weather, type WeatherPlace } from '../lib/weather'
import { Icon } from './Icon'
import { WeatherPanel } from './WeatherPanel'
import './appearance.css'

/** Where the weather comes from: search a place by name, pick it, Celsius or Fahrenheit, or no weather at all. */
function WeatherSettings({ weather, onChange, onDetails }: { weather: Weather | undefined; onChange: () => void; onDetails: () => void }) {
  const [q, setQ] = useState('')
  const [found, setFound] = useState<WeatherPlace[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const place = weather?.place

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await f()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  const search = (e: FormEvent) => {
    e.preventDefault()
    if (q.trim().length < 2) return
    void run(async () => {
      const r = await api<{ places: WeatherPlace[] }>(`weather/search?q=${encodeURIComponent(q.trim())}`)
      setFound(r.places)
    })
  }
  const choose = (p: WeatherPlace) =>
    run(async () => {
      await api('weather', { method: 'PUT', json: { ...p, unit: place?.unit ?? 'c' } })
      setFound(null)
      setQ('')
      onChange()
    })
  const unit = (u: 'c' | 'f') =>
    run(async () => {
      await api('weather', { method: 'PUT', json: { unit: u } })
      onChange()
    })
  const forget = () =>
    run(async () => {
      await api('weather', { method: 'DELETE' })
      onChange()
    })

  return (
    <section className="appearance__section" aria-labelledby="appearance-weather">
      <h3 className="appearance__label" id="appearance-weather">
        Weather
      </h3>
      {place ? (
        <div className="appearance__place">
          <span className="appearance__where">
            {placeLine(place)}
            {weather?.now && <span className="appearance__now"> · {weatherLine(weather).split(': ').slice(1).join(': ')}</span>}
          </span>
          <span className="seg" role="group" aria-label="Temperature unit">
            {(['c', 'f'] as const).map((u) => (
              <button key={u} type="button" className="seg__btn" aria-pressed={(place.unit ?? 'c') === u} disabled={busy} onClick={() => void unit(u)}>
                °{u.toUpperCase()}
              </button>
            ))}
          </span>
          {weather?.now && (
            <button className="btn" type="button" onClick={onDetails}>
              Forecast
            </button>
          )}
          <button className="btn btn--quiet" type="button" disabled={busy} onClick={() => void forget()}>
            Remove
          </button>
        </div>
      ) : (
        <p className="appearance__hint">Pick a place to show its weather in the top bar.</p>
      )}
      <form className="appearance__search" onSubmit={search}>
        <span className="field appearance__q">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={place ? 'Another place…' : 'A city or town'}
            aria-label="Search a place"
            autoComplete="off"
          />
        </span>
        <button className="btn" type="submit" disabled={busy || q.trim().length < 2}>
          Search
        </button>
      </form>
      {found && (
        <ul className="appearance__found">
          {!found.length && <li className="appearance__hint">No place by that name.</li>}
          {found.map((p) => (
            <li key={`${p.latitude},${p.longitude}`}>
              <button type="button" className="appearance__pick" disabled={busy} onClick={() => void choose(p)}>
                {placeLine(p)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="appearance__hint signal-text">{error}</p>}
      <p className="appearance__fine">From Open-Meteo: only the place's coordinates leave this machine, every 10 minutes at most.</p>
    </section>
  )
}

/** The appearance menu, from the top bar: the theme (this browser's) and the weather's place (this Marumado's). Once
    a place is chosen the key shows its weather and opens the weather panel, which leads on to this menu. */
export function Appearance({ open, onOpen, onClose, weather, onWeatherChange }: { open: boolean; onOpen: () => void; onClose: () => void; weather: Weather | undefined; onWeatherChange: () => void }) {
  const theme = useTheme()
  const box = useRef<HTMLDivElement>(null)
  const now = weather?.place ? weather.now : null
  // With a place, the key opens the weather itself; its panel leads on to this menu.
  const [details, setDetails] = useState(false)
  const showDetails = () => {
    onClose()
    setDetails(true)
  }

  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) onClose()
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open, onClose])

  return (
    <div className="appearance" ref={box}>
      {/* One key for both: the weather outside once a place is chosen (its sky and temperature), the theme's disc
          before. Either opens the menu. */}
      <button
        className={`stream appearance__key${open ? ' stream--on' : ''}${now && weather?.error ? ' appearance__key--stale' : ''}`}
        type="button"
        onClick={open ? onClose : now ? showDetails : onOpen}
        aria-expanded={open || details}
        aria-haspopup="dialog"
        title={now ? `${weatherLine(weather!)}. Click for the forecast.` : 'Theme and weather'}
      >
        <Icon name={now ? weatherIcon(now) : 'theme'} size={18} />
        {now && (
          <span className="appearance__temp" aria-hidden="true">
            {degrees(now.temperature)}
          </span>
        )}
        <span className="sr-only">{now ? `${weatherLine(weather!)}. Forecast` : 'Theme and weather'}</span>
      </button>
      {open && (
        <div className="appearance__menu" role="dialog" aria-label="Theme and weather">
          <section className="appearance__section" aria-labelledby="appearance-theme">
            <h3 className="appearance__label" id="appearance-theme">
              Theme
            </h3>
            <div className="appearance__themes" role="radiogroup" aria-labelledby="appearance-theme">
              {THEMES.map((t) => (
                <button key={t.id} type="button" role="radio" aria-checked={theme === t.id} className="appearance__theme" onClick={() => setTheme(t.id)}>
                  <span className="appearance__swatch" style={{ background: `linear-gradient(135deg, ${t.swatch[0]} 50%, ${t.swatch[1]} 50%)` }} aria-hidden="true" />
                  {t.label}
                </button>
              ))}
            </div>
          </section>
          <WeatherSettings weather={weather} onChange={onWeatherChange} onDetails={showDetails} />
        </div>
      )}
      {details && weather?.now && (
        <WeatherPanel
          weather={weather}
          onClose={() => setDetails(false)}
          onSettings={() => {
            setDetails(false)
            onOpen()
          }}
        />
      )}
    </div>
  )
}
