/** Reminders, from the top bar's alarm key (components/Reminders.tsx): a line of text and when. Kept by Marumado
    (core/reminders.py), so every browser open on it rings for them. */
export type Reminder = { id: number; text: string; due_at: string; done_at: string | null; created_at: string }

export type RemindersReply = { now: string; reminders: Reminder[]; presets: number[] }

/** A number of minutes as a quick pick says it: 10 min, 1 h, 1 h 30, 1 day, 2 days. */
export function spanLabel(min: number): string {
  if (min < 60) return `${min} min`
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? '' : 's'}`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`
}

/** The quick picks as written in their field: "10m, 30m, 1h, 1h30, 1d". */
export const presetsText = (presets: number[]) =>
  presets.map((min) => (min % 1440 === 0 ? `${min / 1440}d` : min % 60 === 0 ? `${min / 60}h` : min > 60 ? `${Math.floor(min / 60)}h${min % 60}` : `${min}m`)).join(', ')

/** Reads "10m, 30, 1h, 1h30, 2d" back as minutes; null when one of them isn't a span of time. */
export function parsePresets(text: string): number[] | null {
  const out: number[] = []
  for (const part of text.split(/[,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    const m = /^(?:(\d+)\s*d(?:ays?)?)?\s*(?:(\d+)\s*h(?:ours?)?)?\s*(?:(\d+)\s*(?:m(?:in(?:utes?)?)?)?)?$/.exec(part)
    if (!m || !(m[1] || m[2] || m[3])) return null
    const min = Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)
    if (!min) return null
    out.push(min)
  }
  return out.length ? out : null
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()

/** When it rings, as a person says it: "14:30", "tomorrow 09:00", "Fri 12 Dec 09:00". */
export function whenLabel(iso: string, now = new Date()): string {
  const at = new Date(iso)
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (sameDay(at, now)) return time
  const tomorrow = new Date(now)
  tomorrow.setDate(now.getDate() + 1)
  if (sameDay(at, tomorrow)) return `tomorrow ${time}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameDay(at, yesterday)) return `yesterday ${time}`
  const date = at.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', ...(at.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
  return `${date} ${time}`
}

/** How far off it is: "in 25 min", "in 3 h", "in 2 days", "now", "12 min ago". */
export function untilLabel(iso: string, now = Date.now()): string {
  const min = Math.round((Date.parse(iso) - now) / 60_000)
  const abs = Math.abs(min)
  if (abs < 1) return 'now'
  const span = abs < 60 ? `${abs} min` : abs < 1440 ? `${Math.round(abs / 60)} h` : `${Math.round(abs / 1440)} day${Math.round(abs / 1440) === 1 ? '' : 's'}`
  return min > 0 ? `in ${span}` : `${span} ago`
}

/** `<input type="date">` and `<input type="time">` values for a moment, in this browser's time. */
export function dateTimeInputs(d: Date): { date: string; time: string } {
  const pad = (n: number) => String(n).padStart(2, '0')
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }
}

/** The ISO time (with its offset) for a date and time typed in this browser's time; null when they don't make one. */
export function fromInputs(date: string, time: string): string | null {
  if (!date || !time) return null
  const d = new Date(`${date}T${time}`)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}
