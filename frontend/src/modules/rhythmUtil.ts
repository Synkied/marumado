import { TIME_ZONE } from '../lib/hub'

/* What rhythm's page and its Listening tab share. */

export type Settings = {
  enabled: boolean
  music: boolean
  late_hour: number
  break_minutes: number
  idle_minutes: number
  categories: string[]
  labels: string[]
  last_sample: number | null
}

export const TZ = encodeURIComponent(TIME_ZONE)
export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
export const hm = (minutes: number) => (minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`)
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export const MIN = 60_000
export const CATEGORY_WORDS: Record<string, string> = {
  code: 'Code',
  chat: 'Chat',
  meeting: 'Meeting',
  browsing: 'Browsing',
  games: 'Games',
  media: 'Media',
  other: 'Other',
}
export const span = (a: number, b: number) => `${clock(a)} – ${clock(b)}`
export const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0)
export const pct = (n: number, total: number) => {
  const p = (n / Math.max(1, total)) * 100
  return p >= 1 ? `${Math.round(p)}%` : '<1%'
}
