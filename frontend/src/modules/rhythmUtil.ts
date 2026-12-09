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
