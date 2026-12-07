import './seal.css'

/** One part of a seal: on (running, working, up), off (idle, stopped), or fault (needs you). */
export type SealPart = 'on' | 'off' | 'fault'

/** share: an arc of 0..1 with a budget tick; parts: one arc per item, as on the module's disc */
export type SealShape = { kind: 'share'; value: number; limit?: number } | { kind: 'parts'; items: SealPart[] }

// The seal's geometry, in its own 40-unit box: a small Braun dial, its 270° scale open at the foot.
const SC = 20
const SR = 15
const S_START = 0.625
const S_SWEEP = 0.75

const sealPt = (r: number, turn: number) => {
  const a = turn * 2 * Math.PI - Math.PI / 2
  return `${(SC + r * Math.cos(a)).toFixed(2)} ${(SC + r * Math.sin(a)).toFixed(2)}`
}
/** An arc along the scale, from one fraction of it to another (0..1). */
const sealArc = (from: number, to: number) => {
  const a = S_START + from * S_SWEEP
  const b = S_START + Math.max(from + 0.0001, to) * S_SWEEP
  return `M${sealPt(SR, a)}A${SR} ${SR} 0 ${b - a > 0.5 ? 1 : 0} 1 ${sealPt(SR, b)}`
}

/** The reading's small dial in the module's colour. A share is one arc along the scale with a tick at its budget;
    parts are one segment per item. */
export function Seal({ seal, off = false, className }: { seal: SealShape | undefined; off?: boolean; className?: string }) {
  let record = null
  if (seal?.kind === 'share') {
    const v = Math.max(0, Math.min(1, seal.value))
    const limit = seal.limit != null ? S_START + Math.max(0, Math.min(1, seal.limit)) * S_SWEEP : null
    record = (
      <>
        {v > 0.004 && <path className="seal__arc" d={sealArc(0, v)} />}
        {limit != null && <path className="seal__limit" d={`M${sealPt(SR - 5, limit)}L${sealPt(SR + 5, limit)}`} />}
      </>
    )
  } else if (seal?.kind === 'parts') {
    const n = seal.items.length
    const gap = n > 1 ? Math.min(0.04, 0.4 / n) : 0
    record = seal.items.map((part, i) => <path key={i} className={`seal__part seal__part--${part}`} d={sealArc(i / n + gap / 2, (i + 1) / n - gap / 2)} />)
  }
  return (
    <svg className={`seal${off ? ' seal--off' : ''}${className ? ` ${className}` : ''}`} viewBox="0 0 40 40" aria-hidden="true">
      <path className="seal__track" d={sealArc(0, 1)} />
      {!off && record}
    </svg>
  )
}
