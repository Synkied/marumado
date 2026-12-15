import { useState, type ReactNode } from 'react'
import { dollars, tokens } from '../lib/format'
import type { UsageRow } from '../lib/types'
import type { Day } from '../lib/usageDays'
import { cached, segments, share, sourceNames, type GroupBy, type SpanStats } from '../lib/usageStats'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const percent = (n: number | null) => (n == null ? '—' : `${n > 99 && n < 100 ? n.toFixed(1) : Math.round(n)}%`)

/** "+12%", "−8%", "no change". */
function signed(n: number): string {
  const r = Math.round(n)
  return r === 0 ? 'no change' : `${r > 0 ? '+' : '−'}${Math.abs(r).toLocaleString()}%`
}

function Figure({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  return (
    <div className="ledger__stat">
      <dt>{label}</dt>
      <dd>
        <span className="ledger__stat-value">{value}</span>
        <span className="ledger__stat-note">{children}</span>
      </dd>
    </div>
  )
}

/** The span's averages, and how its weekdays compare. Over full days only: today is still filling. */
export function Statistics({ stats: s, span }: { stats: SpanStats; span: number }) {
  const top = Math.max(1, ...s.weekdays.map((w) => w ?? 0))
  return (
    <section className="sheet__section" aria-labelledby="usage-stats">
      <h3 id="usage-stats">Averages</h3>
      <dl className="ledger__stats">
        <Figure label="A day worked" value={tokens(s.average)}>
          {s.averageCost > 0 && `${dollars(s.averageCost)} · `}
          {s.days} of {s.range} {s.range === 1 ? 'day' : 'days'}
        </Figure>
        <Figure label="Median day" value={tokens(s.median)}>
          half the days worked used less
        </Figure>
        <Figure label="30 days at this pace" value={s.month.cost > 0 ? dollars(s.month.cost) : tokens(s.month.total)}>
          {s.month.cost > 0 ? `${tokens(s.month.total)} tokens, at API prices` : 'tokens'}
        </Figure>
        <Figure label="Change" value={s.change == null ? '—' : signed(s.change)}>
          {span === 0 ? 'pick a span to compare it' : s.change == null ? `no full ${span} days before to compare` : `against the ${span} days before`}
        </Figure>
        <Figure label="Calls a day worked" value={Math.round(s.callsPerDay).toLocaleString()}>
          to the models
        </Figure>
        <Figure label="A call" value={tokens(s.perCall)}>
          {s.costPerCall != null && `${dollars(s.costPerCall)} · `}
          {tokens(s.outputPerCall)} written
        </Figure>
        <Figure label="Read from cache" value={percent(s.cached)}>
          of the tokens sent
        </Figure>
        <Figure label="A million tokens" value={s.perMillion == null ? '—' : dollars(s.perMillion)}>
          {s.perMillion == null ? 'no priced model' : 'all kinds together, at API prices'}
        </Figure>
      </dl>
      {s.range >= 7 && (
        <figure className="ledger__week">
          <figcaption>An average week, days off counted</figcaption>
          <ol>
            {s.weekdays.map((w, i) => (
              <li key={WEEKDAYS[i]}>
                <span className="ledger__num">{w == null ? '—' : tokens(w)}</span>
                <span className="ledger__week-bar" aria-hidden="true">
                  <span style={{ height: w ? `max(2px, ${(w / top) * 100}%)` : 0 }} />
                </span>
                <span>{WEEKDAYS[i]}</span>
              </li>
            ))}
          </ol>
        </figure>
      )}
      <p className="ledger__note">Over full days: today is left out until it is over.</p>
    </section>
  )
}

const BY: [GroupBy, string][] = [
  ['source', 'Sources'],
  ['project', 'Projects'],
  ['model', 'Models'],
]
const FOLD = 12

/** Sources (VMs, hosts), projects or models side by side, with the same figures for each; then where each project's
    (or model's) tokens were used, source by source. `days` is newest first. Comparing sources ignores the source
    filter: it is how one is picked. */
export function Compare({ rows, priced, days, source, onSource }: { rows: UsageRow[]; priced: string[]; days: Day[]; source: string | null; onSource: (name: string | null) => void }) {
  const [by, setBy] = useState<GroupBy>('source')
  const [open, setOpen] = useState(false)
  const from = days[days.length - 1].day
  const to = days[0].day
  const kept = source && by !== 'source' ? rows.filter((r) => r[1] === source) : rows
  const all = segments(kept, priced, by, from, to)
  const whole = all.reduce((t, s) => t + s.total, 0)
  const shown = open || all.length <= FOLD + 1 ? all : all.slice(0, FOLD)
  // Every source used in these days, in the order of the filter's chips.
  const inRange = new Set(kept.filter((r) => r[0] >= from && r[0] <= to).map((r) => r[1]))
  const across = sourceNames({ rows, sources: [], priced }).filter((n) => inRange.has(n))
  const noun = by === 'source' ? 'Source' : by === 'project' ? 'Project' : 'Model'
  const label = (name: string) => (name === '?' ? 'unknown model' : name)

  return (
    <section className="sheet__section" aria-labelledby="usage-compare">
      <div className="ledger__kept-head">
        <h3 id="usage-compare">Side by side</h3>
        <div className="seg" role="group" aria-label="Compare">
          {BY.map(([id, name]) => (
            <button
              key={id}
              type="button"
              className="seg__btn"
              aria-pressed={by === id}
              onClick={() => {
                setBy(id)
                setOpen(false)
              }}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="ledger__scroll" role="region" aria-labelledby="usage-compare" tabIndex={0}>
        <table className="ledger__table ledger__compare-table">
          <thead>
            <tr>
              <th scope="col">{noun}</th>
              <th scope="col">Share</th>
              <th scope="col">Tokens</th>
              <th scope="col">Cost</th>
              <th scope="col">Days worked</th>
              <th scope="col">A day worked</th>
              <th scope="col">Calls</th>
              <th scope="col">A call</th>
              <th scope="col">From cache</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((s) => (
              <tr key={s.name} className={by === 'source' && s.name === source ? 'is-picked' : undefined}>
                <th scope="row" title={label(s.name)}>
                  {by === 'source' && all.length > 1 ? (
                    <button type="button" className="recap__again" aria-pressed={s.name === source} onClick={() => onSource(s.name === source ? null : s.name)}>
                      {s.name}
                    </button>
                  ) : (
                    label(s.name)
                  )}
                </th>
                <td>{share(s.total, whole)}</td>
                <td>{tokens(s.total)}</td>
                <td>{s.cost > 0 ? dollars(s.cost) : '—'}</td>
                <td>{s.days}</td>
                <td>{tokens(s.total / s.days)}</td>
                <td>{s.calls.toLocaleString()}</td>
                <td>{s.calls ? tokens(s.total / s.calls) : '—'}</td>
                <td>{percent(cached(s))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {by !== 'source' && across.length > 1 && (
        <>
          <h3 id="usage-across">Tokens on each source</h3>
          <div className="ledger__scroll" role="region" aria-labelledby="usage-across" tabIndex={0}>
            <table className="ledger__table ledger__compare-table">
              <thead>
                <tr>
                  <th scope="col">{noun}</th>
                  {across.map((n) => (
                    <th scope="col" key={n}>
                      {n}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => (
                  <tr key={s.name}>
                    <th scope="row" title={label(s.name)}>
                      {label(s.name)}
                    </th>
                    {across.map((n) => {
                      const t = s.across.get(n) ?? 0
                      return (
                        <td key={n}>
                          {t ? (
                            <>
                              {tokens(t)} <span className="ledger__share">{share(t, s.total)}</span>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {shown.length < all.length && (
        <button className="chip ledger__more" type="button" onClick={() => setOpen(true)}>
          {all.length - shown.length} more
        </button>
      )}
    </section>
  )
}
