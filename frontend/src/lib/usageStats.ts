import { empty, plus, sumDays, type Day, type Sum } from './usageDays'
import type { UsageReport, UsageRow } from './types'

/** The sources that used anything, largest first. */
export function sourceNames(report: UsageReport | undefined): string[] {
  const totals = new Map<string, number>()
  for (const r of report?.rows ?? []) totals.set(r[1], (totals.get(r[1]) ?? 0) + rowTotal(r))
  return [...totals].sort((a, b) => b[1] - a[1]).map(([name]) => name)
}

/** The report with one source's rows only. */
export function ofReport(report: UsageReport | undefined, source: string): UsageReport | undefined {
  return report && { ...report, rows: report.rows.filter((r) => r[1] === source) }
}

const rowTotal = (r: UsageRow) => r[5] + r[6] + r[7] + r[8] + r[9]

/** "4%", "<1%". */
export function share(n: number, of: number): string {
  const p = of ? (n / of) * 100 : 0
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`
}

/** The share (0–100) of what was sent to the models that came from the cache; null when nothing was sent. */
export function cached(s: Sum): number | null {
  const sent = s.tokens.input + s.tokens.cache_write + s.tokens.cache_read
  return sent ? (s.tokens.cache_read / sent) * 100 : null
}

/** A span's figures. Days are full ones: today, still filling, is left out (unless it is all there is). */
export type SpanStats = {
  /** Days worked, of the `range` days counted. */
  days: number
  range: number
  /** Tokens and cost on an average day worked, and the median day's tokens. */
  average: number
  averageCost: number
  median: number
  callsPerDay: number
  /** Tokens, output and cost of an average call; the cost over calls to priced models only. */
  perCall: number
  outputPerCall: number
  costPerCall: number | null
  /** What a million tokens cost, over priced models only. */
  perMillion: number | null
  cached: number | null
  /** Thirty days at the span's pace, days off counted. */
  month: { total: number; cost: number }
  /** Against as many days before: the change in percent; null when they go back further than the ledger. */
  change: number | null
  /** The average of each weekday, Monday first, days off counted; null for a weekday the span doesn't hold. */
  weekdays: (number | null)[]
}

/** The figures of the last `span` days of `all` (newest first; 0 for every day). */
export function spanStats(all: Day[], span: number): SpanStats {
  const past = all.slice(1)
  const full = span ? past.slice(0, span) : past
  const range = full.some((d) => d.calls) ? full : all.slice(0, 1)
  const used = range.filter((d) => d.calls)
  const sum = sumDays(range)
  const n = used.length || 1
  const sorted = used.map((d) => d.total).sort((a, b) => a - b)
  const mid = sorted.length >> 1

  const priced = [...sum.models.values()].filter((m) => m.priced).reduce(plus, empty())
  const before = span ? past.slice(span, span * 2) : []
  const beforeTotal = before.reduce((t, d) => t + d.total, 0)

  const weekdays = Array.from({ length: 7 }, () => ({ total: 0, days: 0 }))
  for (const d of range) {
    const [y, m, date] = d.day.split('-').map(Number)
    const w = weekdays[(new Date(y, m - 1, date).getDay() + 6) % 7]
    w.total += d.total
    w.days++
  }

  return {
    days: used.length,
    range: range.length,
    average: sum.total / n,
    averageCost: sum.cost / n,
    median: !sorted.length ? 0 : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2,
    callsPerDay: sum.calls / n,
    perCall: sum.calls ? sum.total / sum.calls : 0,
    outputPerCall: sum.calls ? sum.tokens.output / sum.calls : 0,
    costPerCall: priced.calls ? priced.cost / priced.calls : null,
    perMillion: priced.total ? (priced.cost / priced.total) * 1_000_000 : null,
    cached: cached(sum),
    month: { total: (sum.total / range.length) * 30, cost: (sum.cost / range.length) * 30 },
    change: span > 0 && before.length === span && beforeTotal > 0 ? (sum.total / beforeTotal - 1) * 100 : null,
    weekdays: weekdays.map((w) => (w.days ? w.total / w.days : null)),
  }
}

export type GroupBy = 'source' | 'project' | 'model'
const COLUMN: Record<GroupBy, 1 | 2 | 3> = { source: 1, project: 2, model: 3 }

/** One source, project or model: what it used, on how many days, and (`across`) how that splits over the sources. */
export type Segment = Sum & { name: string; days: number; across: Map<string, number> }

/** The rows between two days (both included) by source, project or model, largest first. */
export function segments(rows: UsageRow[], priced: string[], by: GroupBy, from: string, to: string): Segment[] {
  const known = new Set(priced)
  const out = new Map<string, { sum: Sum; days: Set<string>; across: Map<string, number> }>()
  for (const r of rows) {
    if (r[0] < from || r[0] > to) continue
    const key = r[COLUMN[by]]
    let g = out.get(key)
    if (!g) out.set(key, (g = { sum: empty(), days: new Set(), across: new Map() }))
    const total = rowTotal(r)
    g.sum = plus(g.sum, {
      tokens: { input: r[5], cache_write: r[6] + r[7], cache_read: r[8], output: r[9] },
      total,
      calls: r[4],
      cost: r[10],
      priced: known.has(r[3]),
    })
    g.days.add(r[0])
    g.across.set(r[1], (g.across.get(r[1]) ?? 0) + total)
  }
  return [...out].map(([name, g]) => ({ ...g.sum, name, days: g.days.size, across: g.across })).sort((a, b) => b.total - a.total)
}
