import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { agentKey } from '../lib/agents'
import type { Agent, AgentStatus } from '../lib/types'
import { Drawing, isLook, LOOK_KEYS } from './kitchen'
import './pet.css'

/** How a pet takes a change of state, once, then holds still: a hop when its turn is done, a start when it
    needs you, a stretch as it gets to work, settling down when it goes idle. */
type Moment = 'hop' | 'startle' | 'stretch' | 'settle'
const MOMENT_MS = 900

function momentOf(from: AgentStatus, to: AgentStatus): Moment | null {
  if (to === 'done') return 'hop'
  if (to === 'blocked') return 'startle'
  if (to === 'working' && from !== 'working') return 'stretch'
  if (to === 'idle' && from !== 'unknown') return 'settle'
  return null
}

/** The moment playing for `status`, if it just changed. Nothing on first sight: a page opening isn't news. */
function useMoment(status: AgentStatus): Moment | null {
  const prev = useRef(status)
  const [moment, setMoment] = useState<Moment | null>(null)
  useEffect(() => {
    const from = prev.current
    if (from === status) return
    prev.current = status
    const m = momentOf(from, status)
    setMoment(m)
    if (!m) return
    const timer = window.setTimeout(() => setMoment(null), MOMENT_MS)
    return () => window.clearTimeout(timer)
  }, [status])
  return moment
}

/** A look from the kitchen in its round window, posed by what its agent is doing. Decorative: the control that holds it
    carries the words. */
export function PetFace({ look, status, size }: { look: string; status: AgentStatus; size: number }) {
  const moment = useMoment(status)
  return (
    <span className={`pet pet--${status}${moment ? ` pet--${moment}` : ''}`} style={{ '--pet': `${size}px` } as CSSProperties} aria-hidden="true">
      <span className="pet__body">
        <Drawing look={look} status={status} />
      </span>
    </span>
  )
}

/** What an agent is drawn as. Without a character (an older Marumado, or one that couldn't save it), always the same one
    for the same pane. */
export function lookOf(a: Agent): string {
  const look = a.character?.look
  if (isLook(look)) return look
  let h = 0
  for (const c of agentKey(a)) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return LOOK_KEYS[h % LOOK_KEYS.length]
}

/** One agent, as the character its project knows it by (backend core/characters.py). */
export function Pet({ agent, size }: { agent: Agent; size: number }) {
  return <PetFace look={lookOf(agent)} status={agent.status} size={size} />
}
