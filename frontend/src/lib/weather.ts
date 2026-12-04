import type { IconName } from '../components/Icon'

/** A place to take the weather of (core/weather.py). */
export type WeatherPlace = { name: string; region: string; country: string; latitude: number; longitude: number; unit?: 'c' | 'f' }

export type WeatherNow = {
  temperature: number | null
  feels_like: number | null
  wind: number | null
  code: number
  words: string
  kind: 'clear' | 'partly' | 'cloud' | 'fog' | 'rain' | 'snow' | 'storm'
  day: boolean
  high: number | null
  low: number | null
  rain_chance: number | null
}

/** GET /api/weather: the place chosen (none yet: null), its weather, and why it couldn't be read. */
export type Weather = { place: WeatherPlace | null; now: WeatherNow | null; error: string }

export const WEATHER_POLL_MS = 10 * 60_000

export function weatherIcon(w: WeatherNow): IconName {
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
