import type { IconName } from '../components/Icon'

/** A place to take the weather of (core/weather.py). */
export type WeatherPlace = { name: string; region: string; country: string; latitude: number; longitude: number; unit?: 'c' | 'f' }

export type WeatherKind = 'clear' | 'partly' | 'cloud' | 'fog' | 'rain' | 'snow' | 'storm'

/** One hour ahead, in the place's own time (`2026-12-07T14:00`). */
export type WeatherHour = {
  time: string
  temperature: number | null
  rain_chance: number | null
  code: number
  words: string
  kind: WeatherKind
  day: boolean
}

/** One day ahead (`2026-12-07`); sunrise and sunset in the place's own time. */
export type WeatherDay = {
  date: string
  code: number
  words: string
  kind: WeatherKind
  high: number | null
  low: number | null
  rain_chance: number | null
  precipitation: number | null
  sunrise: string | null
  sunset: string | null
  uv_max: number | null
  wind_max: number | null
}

export type WeatherNow = {
  temperature: number | null
  feels_like: number | null
  wind: number | null
  code: number
  words: string
  kind: WeatherKind
  day: boolean
  high: number | null
  low: number | null
  rain_chance: number | null
  // The weather panel's details. Optional: a reading kept from before they were fetched has none.
  wind_direction?: number | null
  gusts?: number | null
  humidity?: number | null
  pressure?: number | null
  cloud_cover?: number | null
  precipitation?: number | null
  uv?: number | null
  sunrise?: string | null
  sunset?: string | null
  time?: string | null
  timezone?: string
  units?: { wind: string; precipitation: string }
  hours?: WeatherHour[]
  days?: WeatherDay[]
}

/** GET /api/weather: the place chosen (none yet: null), its weather, and why it couldn't be read. */
export type Weather = { place: WeatherPlace | null; now: WeatherNow | null; error: string }

export const WEATHER_POLL_MS = 10 * 60_000

export function weatherIcon(w: { kind: WeatherKind; day: boolean }): IconName {
  if (w.kind === 'clear') return w.day ? 'sun' : 'moon'
  if (w.kind === 'partly') return w.day ? 'partly' : 'partly-night'
  return w.kind
}

export const degrees = (n: number | null | undefined) => (n == null ? '–' : `${Math.round(n)}°`)

export const placeLine = (p: WeatherPlace) => [p.name, p.region, p.country].filter(Boolean).join(', ')

/** The weather in words, for a title and screen readers. */
export function weatherLine(w: Weather): string {
  if (!w.place || !w.now) return w.error || 'No weather yet'
  const n = w.now
  const unit = w.place.unit === 'f' ? 'F' : 'C'
  return [
    `${w.place.name}: ${n.words}, ${degrees(n.temperature)}${unit}`,
    n.feels_like != null && Math.round(n.feels_like) !== Math.round(n.temperature ?? NaN) ? `feels like ${degrees(n.feels_like)}` : '',
    n.high != null && n.low != null ? `today ${degrees(n.low)} to ${degrees(n.high)}` : '',
    n.rain_chance ? `${n.rain_chance}% chance of rain` : '',
    w.error ? '(not updated: Open-Meteo did not answer)' : '',
  ]
    .filter(Boolean)
    .join(', ')
}

/** `2026-12-07T14:05` → `14:05`: the place's own clock, as Open-Meteo gives it. */
export const clockOf = (t: string | null | undefined) => (t && t.length >= 16 ? t.slice(11, 16) : '–')

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']

/** Where the wind comes from, in degrees, as a point of the compass. */
export const compass = (deg: number | null | undefined) => (deg == null ? '' : COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16])

/** The UV index in words (WHO's bands). */
export function uvWords(uv: number | null | undefined): string {
  if (uv == null) return ''
  const n = Math.round(uv)
  return n <= 2 ? 'Low' : n <= 5 ? 'Moderate' : n <= 7 ? 'High' : n <= 10 ? 'Very high' : 'Extreme'
}

/** The time between two clock readings of one day (`HH:MM`), as `9h 12m`. */
export function daylight(rise: string | null | undefined, set: string | null | undefined): string {
  if (!rise || !set) return ''
  const mins = (t: string) => Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16))
  const d = mins(set) - mins(rise)
  return d > 0 ? `${Math.floor(d / 60)}h ${String(d % 60).padStart(2, '0')}m` : ''
}

/** `2026-12-07` → `Today`, `Tue`… (`Tomorrow` for the second day). */
export function dayName(date: string, i: number): string {
  if (i === 0) return 'Today'
  if (i === 1) return 'Tomorrow'
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, {
    weekday: 'short',
  })
}
