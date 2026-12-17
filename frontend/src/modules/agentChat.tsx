import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as DropEvent, type ReactNode } from 'react'
import { Markdown } from '../components/Markdown'
import { sourceOf, sourceQuery } from '../lib/agents'
import { api } from '../lib/api'
import { Icon } from '../components/Icon'
import { bare, meterOf, readFooter, readLive, readMenu, readQuestion } from '../lib/liveScreen'
import { Secret } from '../lib/streaming'
import type { Agent, AgentTrace, TraceStep } from '../lib/types'
import { choices, tail } from './agentInbox'
import { span } from './trace'
import './agentChat.css'

/** An agent's session as a chat, beside its live terminal, the way Claude Code reads on the web: what you and it
    wrote, set as text, every tool it called in the flow (a command with its output, an edit with its diff, its todo
    list), the screenshots and pictures where they came, and a chat box to write to it.

    The steps come from its session record (GET agents/<pane>/trace), which it writes a block at a time. What it is
    doing right now comes from its screen (GET agents/<pane>/output): the status line, the reply it is still writing,
    and, when it waits on you, the question with its choices as buttons. */

const FIRST = 400 // steps read at first: the end of a long session

type Loaded = { trace: AgentTrace | null; steps: TraceStep[]; error: string }

function useConversation(paneId: string, source: number, every: number) {
  const [state, setState] = useState<Loaded>({ trace: null, steps: [], error: '' })
  const have = useRef<{ path: string; steps: TraceStep[] }>({ path: '', steps: [] })
  const base = `agents/${encodeURIComponent(paneId)}/trace?${sourceQuery(source)}`
  const load = useCallback(
    async (earlier = false, to?: number): Promise<void> => {
      const mine = have.current
      const from = earlier ? Math.max(0, to ?? (mine.steps[0]?.i ?? 0) - FIRST) : mine.steps.length ? mine.steps[mine.steps.length - 1].i + 1 : -FIRST
      try {
        const t = await api<AgentTrace>(`${base}&from=${from}`)
        if (t.found) {
          if (mine.path && t.path !== mine.path) {
            // Another session (cleared, or a new agent in the pane): start again from its end.
            have.current = { path: '', steps: [] }
            return load()
          }
          // The steps that may still change (a tool still running) come again: those replace ours. Nothing new keeps
          // the same list, so the conversation isn't set again on every poll.
          const kept = mine.steps.filter((x) => x.i < t.from)
          have.current = { path: t.path, steps: t.steps.length || kept.length < mine.steps.length ? [...kept, ...t.steps] : mine.steps }
        }
        // The record's header compared as text, its steps by identity: nothing new, nothing set, nothing rendered again.
        const head = JSON.stringify({ ...t, steps: undefined })
        setState((s) => (s.steps === have.current.steps && !s.error && s.trace && JSON.stringify({ ...s.trace, steps: undefined }) === head ? s : { trace: t, steps: have.current.steps, error: '' }))
      } catch (err) {
        setState((s) => ({ ...s, error: err instanceof Error ? err.message : "Couldn't read the agent's record." }))
      }
    },
    [base],
  )
  useEffect(() => {
    load()
    const id = window.setInterval(() => document.visibilityState === 'visible' && load(), every)
    return () => window.clearInterval(id)
  }, [load, every])
  const refresh = useCallback(() => load(), [load])
  const earlier = useCallback(() => load(true), [load])
  // Every step from `to` on: a pinned message from before the steps read so far.
  const reach = useCallback((to: number) => load(true, to), [load])
  return { ...state, refresh, earlier, reach }
}

/** A message pinned in the session, to go back to (GET agents/pins, core/views.py): which step, and what it said. */
type Pin = { step: number; kind: 'you' | 'say'; t: number; text: string }
const pinOf = (s: TraceStep): Pin => ({ step: s.i, kind: s.kind === 'you' ? 'you' : 'say', t: s.t, text: s.detail || s.title })

function usePins(source: number, path: string) {
  const [pins, setPins] = useState<Pin[]>([])
  const [error, setError] = useState('')
  const url = `agents/pins?${sourceQuery(source)}&path=${encodeURIComponent(path)}`
  useEffect(() => {
    setPins([])
    setError('')
    if (!path) return
    let on = true
    api<{ pins: Pin[] }>(url).then(
      (r) => on && setPins(r.pins),
      () => on && setPins([]), // none shown; pinning one says what went wrong
    )
    return () => {
      on = false
    }
  }, [url, path])
  // At once, then as kept: what it says back, or as it was if that failed.
  const toggle = useCallback(
    async (pin: Pin) => {
      const was = pins
      const on = was.some((p) => p.step === pin.step)
      setPins(on ? was.filter((p) => p.step !== pin.step) : [...was, pin].sort((a, b) => a.step - b.step))
      setError('')
      try {
        const r = on ? await api<{ pins: Pin[] }>(`${url}&step=${pin.step}`, { method: 'DELETE' }) : await api<{ pins: Pin[] }>(url, { method: 'POST', json: { path, ...pin } })
        setPins(r.pins)
      } catch (err) {
        setPins(was)
        setError(err instanceof Error ? err.message : `Couldn't ${on ? 'unpin' : 'pin'} it.`)
      }
    },
    [pins, url, path],
  )
  return { pins, error, toggle }
}

/** How the conversation is set, remembered per browser. */
type Display = { size: 's' | 'm' | 'l'; width: 'narrow' | 'wide' | 'full'; density: 'compact' | 'roomy'; tools: 'open' | 'folded'; thinking: 'shown' | 'hidden' }
const DISPLAY: Display = { size: 'm', width: 'wide', density: 'compact', tools: 'folded', thinking: 'shown' }
const DISPLAY_KEY = 'marumado.chat-display'

function useDisplay(): [Display, (d: Display) => void] {
  const [display, setDisplay] = useState<Display>(() => {
    try {
      return { ...DISPLAY, ...JSON.parse(localStorage.getItem(DISPLAY_KEY) || '{}') }
    } catch {
      return DISPLAY
    }
  })
  const set = (d: Display) => {
    setDisplay(d)
    try {
      localStorage.setItem(DISPLAY_KEY, JSON.stringify(d))
    } catch {
      // private mode: for this visit only
    }
  }
  return [display, set]
}

const CHOICES: { key: keyof Display; label: string; options: [string, string][] }[] = [
  { key: 'size', label: 'Text', options: [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']] },
  { key: 'width', label: 'Width', options: [['narrow', 'Narrow'], ['wide', 'Wide'], ['full', 'Full']] },
  { key: 'density', label: 'Spacing', options: [['compact', 'Compact'], ['roomy', 'Roomy']] },
  { key: 'tools', label: 'Commands and edits', options: [['open', 'Shown'], ['folded', 'Folded']] },
  { key: 'thinking', label: 'Thinking', options: [['shown', 'Shown'], ['hidden', 'Hidden']] },
]

/** The Display menu: how big, how wide, how dense, and what is folded. Not modal: Escape or a click elsewhere closes it. */
function DisplayMenu({ display, onChange }: { display: Display; onChange: (d: Display) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  return (
    <div className="chat__display" ref={ref}>
      <button type="button" className="btn btn--quiet chat__display-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="sliders" size={16} /> Display
      </button>
      {open && (
        <div className="chat__display-menu" role="group" aria-label="Display">
          {CHOICES.map((c) => (
            <div className="chat__display-row" key={c.key}>
              <span className="chat__display-label">{c.label}</span>
              <div className="seg" role="group" aria-label={c.label}>
                {c.options.map(([value, label]) => (
                  <button key={value} type="button" className="seg__btn" aria-pressed={display[c.key] === value} onClick={() => onChange({ ...display, [c.key]: value })}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <button type="button" className="btn btn--quiet" onClick={() => onChange(DISPLAY)}>
            Back to the defaults
          </button>
        </div>
      )}
    </div>
  )
}

/** The agent's screen: often while it works or waits on you, now and then otherwise (for its status line). */
function useScreen(paneId: string, source: number, every: number | null) {
  const [screen, setScreen] = useState('')
  const url = `agents/${encodeURIComponent(paneId)}/output?lines=80&${sourceQuery(source)}`
  const read = useCallback(async () => {
    try {
      setScreen((await api<{ output: string }>(url)).output)
    } catch {
      // the record still shows what it did; the live line just goes quiet
    }
  }, [url])
  useEffect(() => {
    if (every === null) {
      setScreen('')
      return
    }
    read()
    const id = window.setInterval(() => document.visibilityState === 'visible' && read(), every)
    return () => window.clearInterval(id)
  }, [read, every])
  return { screen, read }
}

/** The session in the order it happened: messages, and every step between, a run of three or more looks
    (reading, searching) folded into one line. */
type Item = { kind: 'you' | 'say' | 'compact'; step: TraceStep } | { kind: 'step'; step: TraceStep } | { kind: 'looks'; steps: TraceStep[] }

const looks = (s: TraceStep) => (s.kind === 'read' || s.kind === 'search') && s.ok !== false && !s.images?.length

function itemsOf(steps: TraceStep[]): Item[] {
  const out: Item[] = []
  let run: TraceStep[] = []
  const flush = () => {
    if (run.length >= 3) out.push({ kind: 'looks', steps: run })
    else out.push(...run.map((step): Item => ({ kind: 'step', step })))
    run = []
  }
  for (const s of steps) {
    if (looks(s)) {
      run.push(s)
      continue
    }
    flush()
    out.push(s.kind === 'you' || s.kind === 'say' || s.kind === 'compact' ? { kind: s.kind, step: s } : { kind: 'step', step: s })
  }
  flush()
  return out
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

type Shown = { src: string; caption: string }
/** One picture of the session, for the Images panel: where it came, and what it was. */
type Picture = Shown & { id: string; step: number; t: number }
/** A / command the agent takes (GET agents/<pane>/commands): its own, or one its owner added. */
type Command = { name: string; description: string; kind: 'built-in' | 'custom' | 'skill' }

function useCommands(paneId: string, source: number, kind: string) {
  const [commands, setCommands] = useState<Command[]>([])
  useEffect(() => {
    let on = true
    api<{ commands: Command[] }>(`agents/${encodeURIComponent(paneId)}/commands?${sourceQuery(source)}`)
      .then((r) => on && setCommands(r.commands || []))
      .catch(() => on && setCommands([])) // no suggestions: a / command still goes as typed
    return () => {
      on = false
    }
  }, [paneId, source, kind])
  return commands
}
/** A file dropped, pasted or picked for the next message: its path where the agent runs once it is copied there
    (POST agents/<pane>/files, core/drops.py), or why it couldn't be. */
type Attached = { id: number; name: string; path: string; error: string }
const MAX_FILE = 25 * 1024 * 1024

function useAttached(paneId: string, source: number) {
  const [files, setFiles] = useState<Attached[]>([])
  const next = useRef(0)
  const set = (id: number, change: Partial<Attached>) => setFiles((l) => l.map((a) => (a.id === id ? { ...a, ...change } : a)))
  // Another agent's chat: what waited on this one's isn't its (an upload still going lands on nothing).
  useEffect(() => setFiles([]), [paneId, source])
  const add = useCallback(
    (picked: File[], folders: string[] = []) => {
      for (const name of folders) setFiles((l) => [...l, { id: ++next.current, name, path: '', error: 'A folder: drop the files in it.' }])
      for (const file of picked) {
        const id = ++next.current
        const tooBig = file.size > MAX_FILE ? 'Over 25 MB.' : ''
        setFiles((l) => [...l, { id, name: file.name, path: '', error: tooBig }])
        if (tooBig) continue
        api<{ path: string }>(`agents/${encodeURIComponent(paneId)}/files?${sourceQuery(source)}&name=${encodeURIComponent(file.name)}`, {
          method: 'POST',
          body: file,
          headers: { 'Content-Type': 'application/octet-stream' },
        }).then(
          (r) => set(id, { path: r.path }),
          (err) => set(id, { error: err instanceof Error ? err.message : "Couldn't copy it." }),
        )
      }
    },
    [paneId, source],
  )
  const remove = useCallback((id: number) => setFiles((l) => l.filter((a) => a.id !== id)), [])
  const clear = useCallback(() => setFiles([]), [])
  return { files, add, remove, clear }
}

const hasFiles = (e: DropEvent) => Array.from(e.dataTransfer.types).includes('Files')

/** A message you sent that its record doesn't have yet: when, and the last step there was then. */
type Pending = { text: string; at: number; after: number }
/** The commands that start a new session (Claude Code's /clear and its aliases, Codex's and Pi's /new). */
const RESET = /^\/(clear|new|reset)$/

// Memoized: the Agents page renders again on every change of the hub (the system's figures, every 2s); the conversation
// only when its agent does.
export const AgentConversation = memo(function AgentConversation({ agent, control }: { agent: Agent; control: boolean }) {
  const source = sourceOf(agent)
  const paneId = agent.pane_id
  const working = agent.status === 'working'
  const asking = agent.status === 'blocked'
  const { trace, steps, error, earlier, reach, refresh } = useConversation(paneId, source, working ? 1500 : 4000)
  // A menu open in its terminal (/resume, /model…) is read often, as you move through it.
  const [menuUp, setMenuUp] = useState(false)
  const { screen, read } = useScreen(paneId, source, working ? 1200 : asking ? 2000 : menuUp ? 900 : 6000)
  const [display, setDisplay] = useDisplay()
  const commands = useCommands(paneId, source, agent.kind)
  const shownSteps = useMemo(() => (display.thinking === 'hidden' ? steps.filter((s) => s.kind !== 'think' || /^Updated its plan|^Wrote a plan/.test(s.title)) : steps), [steps, display.thinking])
  const items = useMemo(() => itemsOf(shownSteps), [shownSteps])
  const footer = readFooter(screen, agent.kind)
  const picks = asking ? choices(screen) : []
  const menu = working || asking ? '' : readMenu(screen, agent.kind)
  useEffect(() => setMenuUp(Boolean(menu)), [menu])
  const scroller = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [shown, setShown] = useState<Shown | null>(null)
  // The panel over the conversation's right side: its images, or the messages pinned in it.
  const [panel, setPanel] = useState<'images' | 'pins' | null>(null)
  const [pending, setPending] = useState<Pending[]>([])
  const attached = useAttached(paneId, source)
  const [dragging, setDragging] = useState(false)
  // Files dropped anywhere on the chat go with the next message, when you can write to it.
  const drop = control
    ? {
        onDragEnter: (e: DropEvent) => {
          if (!hasFiles(e)) return
          e.preventDefault()
          setDragging(true)
        },
        onDragOver: (e: DropEvent) => {
          if (!hasFiles(e)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        },
        onDragLeave: (e: DropEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDragging(false),
        onDrop: (e: DropEvent) => {
          setDragging(false)
          if (!hasFiles(e)) return
          e.preventDefault()
          const items = Array.from(e.dataTransfer.items)
          const folder = (i: number) => items[i]?.webkitGetAsEntry?.()?.isDirectory
          const dropped = Array.from(e.dataTransfer.files)
          attached.add(
            dropped.filter((_, i) => !folder(i)),
            dropped.filter((_, i) => folder(i)).map((f) => f.name),
          )
        },
      }
    : {}

  // What you sent shows at once, until the record has it: any message of yours written since, whichever comes first
  // (sent while it works, it is taken in later, maybe along with others). Kept a good while, as it may be busy long.
  const lastYou = [...steps].reverse().find((s) => s.kind === 'you')
  const waiting = pending.filter(
    (p) => Date.now() - p.at < 600000 && !steps.some((s) => s.kind === 'you' && (s.i > p.after || s.t >= p.at - 30000) && bare(s.detail || s.title).includes(bare(p.text).slice(0, 40))),
  )
  // Those its record has are let go: kept, they would show again in the next session after a /clear, which has not.
  useEffect(() => {
    if (waiting.length < pending.length) setPending(waiting)
  }, [waiting, pending])
  // The reply it is still writing, unless the record has it already. Kept a little after it leaves its screen (it
  // stops working, or goes on to a tool), as its record may not have it yet.
  const onScreen = working ? readLive(screen, agent.kind) : { status: '', text: '' }
  const [held, setHeld] = useState<{ text: string; at: number } | null>(null)
  useEffect(() => {
    if (onScreen.text) setHeld({ text: onScreen.text, at: Date.now() })
  }, [onScreen.text])
  // Another session (a /clear in its terminal): what waited on the last one, or was on its screen, is not this one's.
  const path = trace?.found ? trace.path : ''
  const lastPath = useRef(path)
  useEffect(() => {
    if (lastPath.current && path !== lastPath.current) {
      setPending([])
      setHeld(null)
    }
    lastPath.current = path
  }, [path])
  const pinned = usePins(source, path)
  const isPinned = new Set(pinned.pins.map((p) => p.step))
  const live = { ...onScreen, text: onScreen.text || (held && Date.now() - held.at < 20000 ? held.text : '') }
  const sinceYou = lastYou ? steps.filter((s) => s.i > lastYou.i && s.kind === 'say') : steps.filter((s) => s.kind === 'say').slice(-3)
  const liveText = live.text && !sinceYou.some((s) => bare(s.detail).includes(bare(live.text).slice(0, 60))) ? live.text : ''
  // Once it is done, read its record again soon rather than at the slower pace, so its last words come quickly.
  const wasWorking = useRef(working)
  useEffect(() => {
    if (wasWorking.current && !working) {
      const id = window.setTimeout(refresh, 1200)
      wasWorking.current = working
      return () => window.clearTimeout(id)
    }
    wasWorking.current = working
  }, [working, refresh])
  // What you wrote to it, oldest first, for Up and Down in the box: the record's messages, then those it hasn't yet.
  const wrote = [...steps.filter((s) => s.kind === 'you' && s.detail).map((s) => s.detail), ...waiting.map((p) => p.text)]
  const sent = wrote.filter((t, i) => t.trim() && t !== wrote[i - 1])

  const toEnd = useCallback(() => {
    const el = scroller.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, [])
  useLayoutEffect(toEnd, [steps, liveText, live.status, waiting.length, asking, toEnd])
  const onScroll = () => {
    const el = scroller.current
    if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  const send = async (json: { text?: string; keys?: string[] }) => {
    await api(`agents/${encodeURIComponent(paneId)}/input?${sourceQuery(source)}`, { method: 'POST', json })
    if (json.text) {
      follow.current = true
      setHeld(null)
      // A new session: nothing from this one waits on it, and the command itself never shows in a record.
      if (RESET.test(json.text.trim())) setPending([])
      else setPending((p) => [...p, { text: json.text!, at: Date.now(), after: steps.length ? steps[steps.length - 1].i : -1 }])
    }
    window.setTimeout(() => {
      refresh()
      read()
    }, 400)
  }

  const image = (id: string) => `/api/agents/${encodeURIComponent(paneId)}/image?${sourceQuery(source)}&path=${encodeURIComponent(path)}&id=${encodeURIComponent(id)}`
  const pictures = (s: TraceStep, caption = s.title) =>
    s.images?.length ? <Pictures ids={s.images} caption={caption} url={image} onOpen={setShown} onLoad={toEnd} /> : null
  // Every picture of the steps read so far, oldest first: the Images panel, and the lightbox's previous and next.
  const all = steps.flatMap((s) => (s.images || []).map((id): Picture => ({ id, step: s.i, t: s.t, src: image(id), caption: s.kind === 'you' ? 'You sent' : s.title })))
  // Where a picture or a pinned message came, brought into view and marked a moment: from before the steps read so
  // far, once those are read too.
  const [seek, setSeek] = useState<number | null>(null)
  const show = useCallback((step: number) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-step="${step}"]`)
    if (!el) return false
    const box = scroller.current!
    follow.current = false
    // Only the conversation moves (scrollIntoView would move the page around it too): the step in its middle.
    const at = el.getBoundingClientRect().top - box.getBoundingClientRect().top
    box.scrollBy({ top: at - Math.max(0, (box.clientHeight - el.offsetHeight) / 2), behavior: 'smooth' })
    el.classList.remove('chat__flash')
    void el.offsetWidth
    el.classList.add('chat__flash')
    window.setTimeout(() => el.classList.remove('chat__flash'), 1700)
    return true
  }, [])
  const goTo = (step: number) => {
    if (window.matchMedia('(max-width: 720px)').matches) setPanel(null)
    if (show(step) || !steps.length || step >= steps[0].i) return
    follow.current = false
    setSeek(step)
    reach(step)
  }
  // Read and still not there (a step no longer in its record): given up, so it doesn't jump there later.
  useEffect(() => {
    if (seek !== null && (show(seek) || (steps.length && steps[0].i <= seek))) setSeek(null)
  }, [seek, steps, show])
  const pin = (s: TraceStep) => {
    const on = isPinned.has(s.i)
    return (
      <button type="button" className={`pin chat__pin-btn${on ? ' pin--on' : ''}`} onClick={() => pinned.toggle(pinOf(s))} aria-pressed={on} title={on ? 'Unpin it' : 'Pin it: in Pinned above, to go back to'}>
        <Icon name="pin" size={14} />
        <span className={on ? undefined : 'sr-only'}>{on ? 'Pinned' : 'Pin'}</span>
      </button>
    )
  }

  let body: ReactNode
  if (!trace) body = <p className="sheet__empty">{error || 'Reading the agent’s record…'}</p>
  else if (!trace.found && !steps.length) body = <p className="sheet__empty">{error || trace.reason}</p>
  else
    body = (
      <>
        {steps.length > 0 && steps[0].i > 0 && (
          <button type="button" className="btn btn--quiet chat__earlier" onClick={earlier}>
            Show the {plural(Math.min(steps[0].i, FIRST), 'step')} before
          </button>
        )}
        {!steps.length && !waiting.length && <p className="sheet__empty">Nothing in this session yet. Write to it below.</p>}
        <ol className="chat__list">
          {items.map((it) =>
            it.kind === 'you' ? (
              <li key={it.step.i} className={`chat__msg chat__msg--you${isPinned.has(it.step.i) ? ' chat__msg--pinned' : ''}`} data-step={it.step.i}>
                <Secret label="Message">
                  <p className="chat__text">{it.step.detail || it.step.title}</p>
                </Secret>
                {pictures(it.step, 'You sent')}
                <div className="chat__msg-foot">
                  {path && pin(it.step)}
                  <time className="chat__at">{clock(it.step.t)}</time>
                </div>
              </li>
            ) : it.kind === 'say' ? (
              <li key={it.step.i} className={`chat__msg chat__msg--say${isPinned.has(it.step.i) ? ' chat__msg--pinned' : ''}`} data-step={it.step.i}>
                <Secret label="Message">
                  <Markdown text={it.step.detail || it.step.title} />
                </Secret>
                {pictures(it.step)}
                {path && <div className="chat__msg-foot">{pin(it.step)}</div>}
              </li>
            ) : it.kind === 'compact' ? (
              <li key={it.step.i} className="chat__compact">
                <details>
                  <summary>
                    <span>{it.step.title}</span>
                    <time>{clock(it.step.t)}</time>
                  </summary>
                  <Secret label="Summary">
                    <Markdown text={it.step.detail || 'No summary written.'} />
                  </Secret>
                </details>
              </li>
            ) : it.kind === 'looks' ? (
              <Looks key={`l${it.steps[0].i}`} steps={it.steps} />
            ) : (
              <li key={it.step.i} className="chat__tool-item" data-step={it.step.i}>
                <ToolCall s={it.step} live={working} open={display.tools === 'open'} />
                {pictures(it.step)}
              </li>
            ),
          )}
          {waiting.map((p) => (
            <li key={p.at} className="chat__msg chat__msg--you chat__msg--sending">
              <p className="chat__text">{p.text}</p>
              <span className="chat__at">Sent</span>
            </li>
          ))}
          {liveText && (
            <li className="chat__msg chat__msg--say chat__msg--live">
              <Secret label="Message">
                <p className="chat__text">{liveText}</p>
              </Secret>
            </li>
          )}
          {working && (
            <li>
              <Working status={live.status} />
            </li>
          )}
        </ol>
      </>
    )

  return (
    <div className="chat" data-size={display.size} data-width={display.width} data-density={display.density} {...drop}>
      <div className="chat__bar">
        {trace?.found && trace.sure === false && (
          <p className="chat__note">
            {trace.shared} {trace.kind} agents work in this folder and this one’s session can’t be told apart yet: this may be another one’s.
          </p>
        )}
        <div className="chat__tools">
          {pinned.pins.length > 0 && (
            <button type="button" className="btn btn--quiet chat__display-btn" aria-expanded={panel === 'pins'} onClick={() => setPanel(panel === 'pins' ? null : 'pins')}>
              <Icon name="pin" size={16} /> Pinned <span className="chat__count">{pinned.pins.length}</span>
            </button>
          )}
          {all.length > 0 && (
            <button type="button" className="btn btn--quiet chat__display-btn" aria-expanded={panel === 'images'} onClick={() => setPanel(panel === 'images' ? null : 'images')}>
              <Icon name="image" size={16} /> Images <span className="chat__count">{all.length}</span>
            </button>
          )}
          <DisplayMenu display={display} onChange={setDisplay} />
        </div>
      </div>
      {panel === 'images' && all.length > 0 && <Gallery pictures={all} more={steps.length > 0 && steps[0].i > 0} earlier={earlier} onOpen={setShown} onGo={(p) => goTo(p.step)} onClose={() => setPanel(null)} />}
      {panel === 'pins' && pinned.pins.length > 0 && (
        <Pinned
          pins={pinned.pins}
          onGo={(step) => {
            setPanel(null) // your messages sit on the right, under it
            goTo(step)
          }}
          onUnpin={pinned.toggle}
          onClose={() => setPanel(null)}
        />
      )}
      {error && trace && <p className="notice signal-text">{error}</p>}
      {pinned.error && <p className="notice signal-text">{pinned.error}</p>}
      <div className="chat__scroll" ref={scroller} onScroll={onScroll}>
        {body}
      </div>
      {asking && <Prompt screen={screen} control={control} send={send} />}
      {menu && <Menu menu={menu} control={control} send={send} />}
      {!control && <StatusLine footer={footer} control={false} send={send} />}
      {control ? (
        <ChatBox key={paneId} draftKey={`marumado.chat-draft.${source}.${paneId}`} kind={agent.kind} attached={attached} working={working} asking={asking} locked={(asking && picks.length > 0) || Boolean(menu)} menu={Boolean(menu)} commands={commands} sent={sent} send={send} footer={<StatusLine footer={footer} control={control} send={send} />} />
      ) : (
        <p className="chat__note">Watching only (MARUMADO_HERDR_TERMINAL=observe): write to it in its terminal.</p>
      )}
      {shown && <Lightbox shown={shown} pictures={all} onShow={setShown} onClose={() => setShown(null)} />}
      {dragging && (
        <div className="chat__drop" aria-hidden="true">
          <Icon name="file" size={28} />
          <strong>Drop to attach</strong>
          <span>Copied to where the agent runs, and named in your next message</span>
        </div>
      )}
    </div>
  )
})

/** What it is doing right now, from its status line ("Herding… (1m 57s · ↓ 10.1k tokens)"). */
function Working({ status }: { status: string }) {
  const m = status.match(/^(.*?…)\s*\((.*)\)$/)
  return (
    <p className="chat__working" role="status">
      <span className="chat__pulse" aria-hidden="true" />
      <span>{m ? m[1] : status || 'Working…'}</span>
      {m && <span className="chat__working-meta">{m[2]}</span>}
    </p>
  )
}

/** What a question says, cut the way Claude Code lays one out: what it is about ("Bash command"), what it would do
    (the command, the edit), then what it asks ("Do you want to proceed?"). Whatever doesn't fit is the body. */
function partsOf(asked: string): { topic: string; body: string; ask: string } {
  const lines = asked.split('\n')
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  const ask = lines.length > 1 && /\?\s*$/.test(lines[lines.length - 1]) ? lines.pop()!.trim() : ''
  const topic = lines.length > 2 && /^\S/.test(lines[0]) && (!lines[1].trim() || /^\s/.test(lines[1])) ? lines.shift()!.trim() : ''
  const rest = lines.join('\n').replace(/^\n+|\s+$/g, '')
  const indent = Math.min(...rest.split('\n').filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length))
  const body = rest.split('\n').map((l) => l.slice(Number.isFinite(indent) ? indent : 0)).join('\n')
  return { topic, body, ask }
}

const editable = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))

/** When it waits on you: what it asks, set out (what it is about, what it would do, the question), and its choices
    as a menu you click or pick by number, as in the terminal. Docked over the chat box, so it stays in sight. */
function Prompt({ screen, control, send }: { screen: string; control: boolean; send: (json: { keys: string[] }) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const picks = choices(screen)
  const asked = picks.length ? readQuestion(screen) : ''
  const { topic, body, ask } = partsOf(asked)
  // What you picked, until the question changes or goes: one answer per question, no double sends.
  const [sent, setSent] = useState<{ for: string; label: string } | null>(null)
  const shape = `${asked}|${picks.map((c) => c.text).join('|')}`
  const answered = sent && sent.for === shape ? sent.label : ''
  const press = useCallback(
    async (key: string, label: string) => {
      setBusy(true)
      setError('')
      try {
        await send({ keys: [key] })
        setSent({ for: shape, label })
      } catch (err) {
        setError(err instanceof Error ? err.message : "Couldn't reach the agent.")
      } finally {
        setBusy(false)
      }
    },
    [send, shape],
  )
  // 1–9 pick a choice, as in its terminal, unless you are typing somewhere.
  useEffect(() => {
    if (!control || !picks.length || answered) return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || editable(e.target) || busy) return
      const c = picks.find((p) => p.key === e.key)
      if (!c) return
      e.preventDefault()
      press(c.key, c.text)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [control, picks, answered, busy, press])
  const label = (text: string) => text.replace(/\s*\((?:esc|tab|shift\+tab)\)\s*$/i, '')
  return (
    <section className="chat__ask" aria-label="It waits on you" aria-live="polite">
      <header className="chat__ask-head">
        <span className="row__lamp row__lamp--fault" aria-hidden="true" />
        <span className="chat__ask-topic">{topic || 'It waits on you'}</span>
        {control && picks.length > 1 && !answered && <span className="chat__ask-keys">Press 1–{picks.length}</span>}
      </header>
      {picks.length ? (
        <Secret label="Question">
          {body && <pre className="chat__ask-body">{body}</pre>}
          {ask && <p className="chat__ask-q">{ask}</p>}
        </Secret>
      ) : (
        <Secret label="Its screen">
          <pre className="chat__ask-body">{screen ? tail(screen, 10) : 'Reading its screen…'}</pre>
        </Secret>
      )}
      {answered ? (
        <p className="chat__ask-sent" role="status">
          Sent <strong>{label(answered)}</strong>. Waiting for it to go on…
        </p>
      ) : (
        control && (
          <div className="chat__ask-choices" role="group" aria-label="Answer">
            {picks.map((c) => (
              <button key={c.key} type="button" className={`chat__ask-choice${c.current ? ' is-current' : ''}`} disabled={busy} onClick={() => press(c.key, c.text)}>
                <kbd>{c.key}</kbd>
                <span className="chat__ask-text">
                  <span>{label(c.text)}</span>
                  {c.detail && (
                    <span className="chat__ask-detail">
                      <Secret label="Description">{c.detail}</Secret>
                    </span>
                  )}
                </span>
              </button>
            ))}
            {!picks.length && (
              <button type="button" className="chat__ask-choice is-current" disabled={busy} onClick={() => press('enter', 'Enter')}>
                <kbd>↵</kbd>
                <span>Enter</span>
              </button>
            )}
            <button type="button" className="chat__ask-cancel" disabled={busy} onClick={() => press('esc', 'Esc')} title="Cancel, as Esc does in its terminal">
              Esc to cancel
            </button>
          </div>
        )
      )}
      {!control && <p className="chat__note">Watching only: answer in its terminal.</p>}
      {error && <p className="signal-text">{error}</p>}
    </section>
  )
}

const MENU_KEYS: [string, string, string][] = [
  ['up', '↑', 'ArrowUp'],
  ['down', '↓', 'ArrowDown'],
  ['left', '←', 'ArrowLeft'],
  ['right', '→', 'ArrowRight'],
  ['space', 'Space', ' '],
  ['enter', 'Enter', 'Enter'],
]

/** A menu open in its terminal (/resume, /model, /config…), which its record never has: what it shows, its numbered
    choices as buttons, and the keys to move through it. The keys work from here too, unless you are typing somewhere.
    Docked over the chat box, like a question. */
function Menu({ menu, control, send }: { menu: string; control: boolean; send: (json: { keys: string[] }) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lines = menu.split('\n')
  const title = lines.find((l) => l.trim())?.trim() ?? ''
  const picks = choices(menu)
  const press = useCallback(
    async (key: string) => {
      setBusy(true)
      setError('')
      try {
        await send({ keys: [key] })
      } catch (err) {
        setError(err instanceof Error ? err.message : "Couldn't reach the agent.")
      } finally {
        setBusy(false)
      }
    },
    [send],
  )
  useEffect(() => {
    if (!control) return
    const onKey = (e: KeyboardEvent) => {
      // The chat box too while it is empty: you typed /resume there and the menu is what you go on with.
      const box = e.target instanceof HTMLTextAreaElement && e.target.id === 'chat-text' && !e.target.value
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || (editable(e.target) && !box) || busy) return
      const key = e.key === 'Escape' ? 'esc' : (MENU_KEYS.find((k) => k[2] === e.key)?.[0] ?? (picks.some((p) => p.key === e.key) ? e.key : ''))
      if (!key) return
      e.preventDefault()
      press(key)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [control, picks, busy, press])
  return (
    <section className="chat__ask chat__ask--menu" aria-label="Its open menu" aria-live="polite">
      <header className="chat__ask-head">
        <span className="row__lamp" aria-hidden="true" />
        <span className="chat__ask-topic">{title || 'A menu is open'}</span>
        {control && <span className="chat__ask-keys">Arrows, Enter and Esc work here</span>}
      </header>
      <pre className="chat__ask-body">{lines.slice(lines.findIndex((l) => l.trim()) + 1).join('\n').replace(/^\n+/, '')}</pre>
      {control && (
        <div className="chat__menu-keys" role="group" aria-label="Keys">
          {picks.map((c) => (
            <button key={c.key} type="button" className={`chat__ask-choice${c.current ? ' is-current' : ''}`} disabled={busy} onClick={() => press(c.key)}>
              <kbd>{c.key}</kbd>
              <span>{c.text}</span>
            </button>
          ))}
          <div className="chat__menu-row">
            {MENU_KEYS.map(([key, label]) => (
              <button key={key} type="button" className="btn btn--quiet chat__menu-key" disabled={busy} onClick={() => press(key)}>
                {label}
              </button>
            ))}
            <button type="button" className="chat__ask-cancel" disabled={busy} onClick={() => press('esc')} title="Close it, as Esc does in its terminal">
              Esc to close
            </button>
          </div>
        </div>
      )}
      {!control && <p className="chat__note">Watching only: use it in its terminal.</p>}
      {error && <p className="signal-text">{error}</p>}
    </section>
  )
}

/** Claude Code's status line, from under its input box: the model, its usage as small meters, tokens and cost, and
    its mode, which a click moves on (Shift+Tab, as in the terminal). */
function StatusLine({ footer, control, send }: { footer: { parts: string[]; mode: string }; control: boolean; send: (json: { keys: string[] }) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  if (!footer.parts.length && !footer.mode) return <span className="chat__status" />
  const cycle = async () => {
    setBusy(true)
    try {
      await send({ keys: ['shift+tab'] })
    } catch {
      // the next read of its screen says which mode it is in
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="chat__status" aria-label="Status line">
      {footer.mode &&
        (control ? (
          <button type="button" className="chat__mode" disabled={busy} onClick={cycle} title="Switch its mode (Shift+Tab)">
            {footer.mode}
          </button>
        ) : (
          <span className="chat__mode">{footer.mode}</span>
        ))}
      {footer.parts.map((p, i) => {
        const m = meterOf(p)
        return (
          <span key={i} className="chat__stat">
            {m ? (
              <>
                {m.label}
                <span className="chat__meter" role="img" aria-label={`${m.share}% used`}>
                  <span style={{ width: `${m.share}%` }} />
                </span>
                {m.text}
                {m.rest && <span className="chat__stat-rest">{m.rest}</span>}
              </>
            ) : (
              p
            )}
          </span>
        )
      })}
    </span>
  )
}

/** Write to it: Enter sends, Shift+Enter starts a new line. While it works, Stop interrupts it (Esc). */
/** The / commands that fit what is typed (`/` and no space yet), those starting with it first. */
function suggest(commands: Command[], text: string): Command[] {
  if (!/^\/\S*$/.test(text)) return []
  const typed = text.slice(1).toLowerCase()
  const starts = commands.filter((c) => c.name.toLowerCase().startsWith(typed))
  const within = commands.filter((c) => !c.name.toLowerCase().startsWith(typed) && c.name.toLowerCase().includes(typed))
  return [...starts, ...within].slice(0, 8)
}

function ChatBox({ draftKey, kind, attached, working, asking, locked, menu, commands, sent, send, footer }: { draftKey: string; kind: string; attached: ReturnType<typeof useAttached>; working: boolean; asking: boolean; locked: boolean; menu: boolean; commands: Command[]; sent: string[]; send: (json: { text?: string; keys?: string[] }) => Promise<void>; footer: ReactNode }) {
  // What you were writing stays, per agent, when you leave the page and come back (until it is sent).
  const [text, setTextState] = useState(() => {
    try {
      return localStorage.getItem(draftKey) ?? ''
    } catch {
      return ''
    }
  })
  const setText = (value: string) => {
    setTextState(value)
    try {
      if (value) localStorage.setItem(draftKey, value)
      else localStorage.removeItem(draftKey)
    } catch {
      // private mode: the draft lasts as long as the page
    }
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  // Ready to write to as it opens, with a mouse and keyboard at least (on a phone, the keyboard would cover it).
  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches && !editable(document.activeElement)) box.current?.focus({ preventScroll: true })
  }, [])
  // Its height follows its lines, measured on a hidden copy: setting the box itself to auto to measure it moved the
  // conversation above for a moment, and WebKitGTK (the desktop app) repainted all of it on every key.
  const mirror = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    const m = mirror.current
    if (!el || !m) return
    m.style.width = `${el.offsetWidth}px`
    const height = `${Math.min(m.scrollHeight, 240)}px`
    if (el.style.height !== height) el.style.height = height
  }, [text])
  // Up and Down walk what you sent, as a shell does: `back` is how far from the newest (null: your own draft, kept
  // aside meanwhile). Typing makes the message on show your draft.
  const [back, setBack] = useState<number | null>(null)
  const draft = useRef('')
  const recall = (to: number | null) => {
    if (back === null) draft.current = text
    setBack(to)
    setTextState(to === null ? draft.current : sent[sent.length - 1 - to])
  }
  const go = async (json: { text?: string; keys?: string[] }) => {
    setBusy(true)
    setError('')
    try {
      await send(json)
      if (json.text) {
        setText('')
        setBack(null)
        attached.clear()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't reach the agent.")
    } finally {
      setBusy(false)
      box.current?.focus()
    }
  }
  // The files copied over are named after what you wrote: as @<path> to Claude Code, which reads each into the message
  // (a picture as a picture), as the path to the others, which read it themselves.
  const ready = attached.files.filter((f) => f.path)
  const copying = attached.files.some((f) => !f.path && !f.error)
  const withFiles = (value: string) => {
    const named = ready.map((f) => (kind === 'claude' ? `@${f.path}` : f.path)).join(' ')
    // A space after: ending on @<path>, Claude Code's file menu would take the Enter that sends it.
    return named ? `${value.trim() ? `${value.trimEnd()}\n\n` : ''}${named} ` : value
  }
  // While a menu is up, what you type would go into it (a digit picks a choice): answer it first.
  const submit = (value = text) => (value.trim() || ready.length > 0) && !busy && !locked && !copying && go({ text: withFiles(value) })
  const picker = useRef<HTMLInputElement>(null)
  // The / commands as you type one: Enter runs the one picked (as the agent's own menu does), Tab or a click puts
  // it in the box to add what it takes, Escape puts the menu away.
  const [pick, setPick] = useState(0)
  const [dismissed, setDismissed] = useState('')
  const matches = text === dismissed || back !== null ? [] : suggest(commands, text)
  const picked = matches[Math.min(pick, matches.length - 1)]
  useEffect(() => setPick(0), [text])
  const complete = (c: Command) => {
    setText(`/${c.name} `)
    box.current?.focus()
  }
  return (
    <form
      className="chat__box"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <label className="sr-only" htmlFor="chat-text">
        Write to the agent
      </label>
      {matches.length > 0 && (
        <ul id="chat-commands" className="chat__commands" role="listbox" aria-label="Commands">
          {matches.map((c) => (
            <li
              key={c.name}
              id={`chat-command-${c.name}`}
              role="option"
              aria-selected={c === picked}
              className="chat__command"
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setPick(matches.indexOf(c))}
              onClick={() => complete(c)}
            >
              <span className="chat__command-name">/{c.name}</span>
              {c.kind !== 'built-in' && <span className="chat__command-kind">{c.kind === 'skill' ? 'skill' : 'yours'}</span>}
              <span className="chat__command-about">{c.description}</span>
            </li>
          ))}
          <li className="chat__commands-keys" aria-hidden="true">
            Enter runs it · Tab to add arguments · Esc
          </li>
        </ul>
      )}
      {attached.files.length > 0 && (
        <ul className="chat__files" aria-label="Files for your next message">
          {attached.files.map((f) => (
            <li key={f.id} className={`chat__file${f.error ? ' is-failed' : ''}`}>
              <Icon name={/\.(png|jpe?g|gif|webp)$/i.test(f.name) ? 'image' : 'file'} size={14} />
              <span className="chat__file-name" title={f.path || f.name}>
                {f.name}
              </span>
              {!f.path && !f.error && <span className="chat__file-state">Copying…</span>}
              {f.error && <span className="chat__file-state signal-text">{f.error}</span>}
              <button type="button" className="chat__file-remove" onClick={() => attached.remove(f.id)} aria-label={`Remove ${f.name}`}>
                <Icon name="close" size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea ref={mirror} className="chat__input chat__input--mirror" rows={1} value={text} readOnly tabIndex={-1} aria-hidden="true" />
      <textarea
        id="chat-text"
        ref={box}
        className="chat__input"
        rows={1}
        value={text}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={matches.length > 0}
        aria-controls="chat-commands"
        aria-activedescendant={picked ? `chat-command-${picked.name}` : undefined}
        placeholder={menu ? 'A menu is open in its terminal: pick above, or Esc to close it' : locked ? 'Answer its question above first; you can write here meanwhile' : asking ? 'It waits on you: answer above, or write here' : working ? 'Write to it: it reads this once it is done' : 'Write to the agent… (Enter sends, Shift+Enter for a new line)'}
        onChange={(e) => {
          setText(e.target.value)
          setBack(null)
        }}
        onPaste={(e) => {
          // A screenshot or a copied file; not text that comes with a picture of itself (as from a spreadsheet).
          const pasted = Array.from(e.clipboardData.files)
          if (!pasted.length || e.clipboardData.types.includes('text/plain')) return
          e.preventDefault()
          attached.add(pasted)
        }}
        onKeyDown={(e) => {
          if (menu && !text) return // the open menu's keys (Menu), not recalling what you wrote
          if (picked && !e.nativeEvent.isComposing) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setPick((pick + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length)
              return
            }
            if (e.key === 'Tab') {
              e.preventDefault()
              complete(picked)
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation() // the menu, not the sheet around it
              setDismissed(text)
              return
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              submit(`/${picked.name}`)
              return
            }
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            submit()
            return
          }
          // Only from the first line going up, or the last going down, so moving within a long message still works.
          const el = e.currentTarget
          const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing && el.selectionStart === el.selectionEnd
          if (plain && e.key === 'ArrowUp' && !text.slice(0, el.selectionStart).includes('\n') && (back ?? -1) + 1 < sent.length) {
            e.preventDefault()
            recall((back ?? -1) + 1)
          } else if (plain && e.key === 'ArrowDown' && back !== null && !text.slice(el.selectionEnd).includes('\n')) {
            e.preventDefault()
            recall(back ? back - 1 : null)
          }
        }}
      />
      <div className="chat__box-actions">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            attached.add(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        <button type="button" className="btn btn--quiet chat__attach" onClick={() => picker.current?.click()} title="Attach files: or drop them on the chat, or paste a screenshot" aria-label="Attach files">
          <Icon name="plus" size={16} />
        </button>
        {footer}
        {working && (
          <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => go({ keys: ['esc'] })} title="Interrupt it (Esc)">
            Stop
          </button>
        )}
        <button type="submit" className="btn" disabled={busy || locked || copying || (!text.trim() && !ready.length)}>
          Send
        </button>
      </div>
      {error && <p className="signal-text chat__error">{error}</p>}
    </form>
  )
}

/** A run of looking around, folded: "Read 6 files, searched twice". */
const Looks = memo(function Looks({ steps }: { steps: TraceStep[] }) {
  const reads = steps.filter((s) => s.kind === 'read').length
  const searches = steps.length - reads
  const title = [reads && `Read ${plural(reads, 'file')}`, searches && `searched ${plural(searches, 'time')}`].filter(Boolean).join(', ')
  return (
    <li className="chat__tool-item">
      <details className="tool-call">
        <summary className="tool-call__line">
          <span className="tool-call__mark tool-call__mark--read" aria-hidden="true" />
          <span className="tool-call__title">{title.replace(/^s/, 'S')}</span>
        </summary>
        <ul className="tool-call__list">
          {steps.map((s) => (
            <li key={s.i}>
              <Secret label="Path">{s.title}</Secret>
            </li>
          ))}
        </ul>
      </details>
    </li>
  )
})

const MARK: Record<string, string> = { read: 'read', search: 'read', edit: 'edit', run: 'run', agent: 'run', tool: 'run', think: 'think', ask: 'ask', you: 'run', say: 'think' }

/** One tool call, as Claude Code shows it: a line saying what it did, and what came back under it. */
const ToolCall = memo(function ToolCall({ s, live, open }: { s: TraceStep; live: boolean; open: boolean }) {
  const running = s.end === null && live
  const took = s.end !== null && s.end - s.t >= 1000 ? span(s.end - s.t) : ''
  const state = (
    <span className="tool-call__state">
      {running ? <span className="chat__pulse" aria-label="running" /> : s.ok === false ? <span className="rstep__failed">failed</span> : null}
      {took}
    </span>
  )
  const mark = <span className={`tool-call__mark tool-call__mark--${MARK[s.kind]}`} aria-hidden="true" />

  if (s.kind === 'run') {
    const cut = s.cut ?? s.detail.length
    const command = s.detail.slice(0, cut).replace(/^\$ /, '').trim()
    const out = s.detail.slice(cut).trim()
    return (
      <details className={`tool-call tool-call--card${s.ok === false ? ' is-failed' : ''}`} open={open}>
        <summary className="tool-call__line">
          {mark}
          <span className={`tool-call__title${s.sub ? '' : ' tool-call__title--mono'}`}>
            {s.sub ? s.title : <Secret label="Command">{command.split('\n')[0]}</Secret>}
          </span>
          {state}
        </summary>
        <Secret label="Command">
          <Clipped text={`$ ${command}`} lines={6} className="tool-call__command" />
          {out && <Clipped text={out} lines={8} className="tool-call__out" />}
        </Secret>
      </details>
    )
  }
  if (s.kind === 'edit') {
    const changed = s.files?.filter((f) => f.add !== undefined) ?? []
    return (
      <details className={`tool-call tool-call--card${s.ok === false ? ' is-failed' : ''}`} open={open && Boolean(s.detail)}>
        <summary className="tool-call__line">
          {mark}
          <span className="tool-call__title">
            <Secret label="Path">{s.title}</Secret>
          </span>
          {changed.length > 0 && (
            <span className="tool-call__diffstat">
              <span className="diff-add">+{changed.reduce((n, f) => n + (f.add ?? 0), 0)}</span> <span className="diff-del">−{changed.reduce((n, f) => n + (f.del ?? 0), 0)}</span>
            </span>
          )}
          {state}
        </summary>
        {s.detail && (
          <Secret label="Diff">
            <Clipped text={s.detail} lines={14} className="tool-call__diff" diff />
          </Secret>
        )}
      </details>
    )
  }
  if (s.kind === 'think' && /^Updated its plan/.test(s.title)) {
    return (
      <div className="tool-call tool-call--card">
        <div className="tool-call__line">
          {mark}
          <span className="tool-call__title">{s.title.replace('Updated its plan', 'Todo list')}</span>
        </div>
        <ul className="tool-call__todos">
          {s.detail
            .split('\n')
            .filter((l) => /^\[[ x>]\]/.test(l))
            .map((l, n) => (
              <li key={n} className={`todo todo--${l[1] === 'x' ? 'done' : l[1] === '>' ? 'now' : 'next'}`}>
                <span className="todo__box" role="img" aria-label={l[1] === 'x' ? 'done' : l[1] === '>' ? 'in progress' : 'to do'} />
                <Secret label="Todo">{l.slice(4)}</Secret>
              </li>
            ))}
        </ul>
      </div>
    )
  }
  if (s.kind === 'think' && s.title === 'Wrote a plan') {
    return (
      <details className="tool-call tool-call--card" open={open}>
        <summary className="tool-call__line">
          {mark}
          <span className="tool-call__title">Plan</span>
        </summary>
        <div className="tool-call__plan">
          <Secret label="Plan">
            <Markdown text={s.detail} />
          </Secret>
        </div>
      </details>
    )
  }
  if (s.kind === 'ask') {
    return (
      <div className="tool-call tool-call--card tool-call--ask">
        <div className="tool-call__line">
          {mark}
          <span className="tool-call__title">Asked you</span>
          {state}
        </div>
        <Secret label="Question">
          <p className="chat__text tool-call__asked">{s.detail || s.title}</p>
        </Secret>
      </div>
    )
  }
  // Thinking, a sub-agent, a search, any other tool: one line, what it says folded under it.
  const title = s.kind === 'think' ? (s.end !== null && s.end - s.t >= 1000 ? `Thought for ${span(s.end - s.t)}` : 'Thought') : s.title
  const more = s.kind === 'think' ? s.detail : s.detail && s.detail !== s.title ? s.detail : ''
  const line = (
    <>
      {mark}
      <span className="tool-call__title">
        <Secret label="Step">{title}</Secret>
      </span>
      {s.kind !== 'think' && state}
    </>
  )
  if (!more)
    return (
      <div className={`tool-call${s.ok === false ? ' is-failed' : ''}`}>
        <div className="tool-call__line">{line}</div>
      </div>
    )
  return (
    <details className={`tool-call${s.ok === false ? ' is-failed' : ''}`}>
      <summary className="tool-call__line">{line}</summary>
      <Secret label="Step">
        {s.kind === 'think' || s.kind === 'agent' ? (
          <div className="tool-call__thought">
            <Markdown text={more} />
          </div>
        ) : (
          <pre className="tool-call__out">{more}</pre>
        )}
      </Secret>
    </details>
  )
})

/** A long output or diff, its first lines and a button for the rest. */
function Clipped({ text, lines, className, diff = false }: { text: string; lines: number; className: string; diff?: boolean }) {
  const [all, setAll] = useState(false)
  const rows = text.split('\n')
  const shown = all ? rows : rows.slice(0, lines)
  return (
    <>
      <pre className={className}>
        {diff
          ? shown.map((l, i) => (
              <span key={i} className={l.startsWith('@@') ? 'diff-hunk' : l.startsWith('+') ? 'diff-add' : l.startsWith('-') ? 'diff-del' : undefined}>
                {l}
                {'\n'}
              </span>
            ))
          : shown.join('\n')}
      </pre>
      {rows.length > lines && (
        <button type="button" className="tool-call__more" onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all ${rows.length} lines`}
        </button>
      )}
    </>
  )
}

function Pictures({ ids, caption, url, onOpen, onLoad }: { ids: string[]; caption: string; url: (id: string) => string; onOpen: (s: Shown) => void; onLoad: () => void }) {
  return (
    <Secret label="Image">
      <div className="chat__pics">
        {ids.map((id) => (
          <figure className="chat__pic" key={id}>
            <button type="button" className="chat__pic-open" onClick={() => onOpen({ src: url(id), caption })} title="Open it full size">
              <img src={url(id)} alt={caption} loading="lazy" onLoad={onLoad} />
            </button>
          </figure>
        ))}
      </div>
    </Secret>
  )
}

/** Every picture of the session at a glance, newest first, beside the conversation. A click opens one full size;
    "Show where" brings its place in the conversation into view. Not modal: Escape or Close puts it away. */
function Gallery({ pictures, more, earlier, onOpen, onGo, onClose }: { pictures: Picture[]; more: boolean; earlier: () => void; onOpen: (s: Shown) => void; onGo: (p: Picture) => void; onClose: () => void }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('dialog[open]') && onClose()
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [onClose])
  const newest = [...pictures].reverse()
  return (
    <aside className="chat__gallery" aria-label="Images in this session">
      <header className="chat__gallery-head">
        <h3>
          Images <span className="chat__count">{pictures.length}</span>
        </h3>
        <button type="button" className="btn btn--quiet chat__gallery-close" onClick={onClose} aria-label="Close the images">
          <Icon name="close" size={16} />
        </button>
      </header>
      <Secret label="Images">
        <ul className="chat__gallery-grid">
          {newest.map((p) => (
            <li key={p.id} className="chat__gallery-item">
              <button type="button" className="chat__pic-open chat__gallery-open" onClick={() => onOpen(p)} title={`${p.caption} — open it full size`}>
                <img src={p.src} alt={p.caption} loading="lazy" />
              </button>
              <button type="button" className="chat__gallery-where" onClick={() => onGo(p)} title="Show where it came in the conversation">
                <span>{p.caption}</span>
                <time>{clock(p.t)}</time>
              </button>
            </li>
          ))}
        </ul>
      </Secret>
      {more && (
        <button type="button" className="btn btn--quiet chat__gallery-more" onClick={earlier}>
          Look in the steps before
        </button>
      )}
    </aside>
  )
}

/** When a pinned message was written: its time, and its day too when not today (a session can go on for days). */
const when = (t: number) =>
  new Date(t).toDateString() === new Date().toDateString() ? clock(t) : new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** The messages pinned in the session, in the order they came, each read right here (a long one folded to its first
    lines): "Show where" puts the panel away and brings it into view in the conversation, its pin unpins it. Not
    modal: Escape or Close puts it away. */
function Pinned({ pins, onGo, onUnpin, onClose }: { pins: Pin[]; onGo: (step: number) => void; onUnpin: (p: Pin) => void; onClose: () => void }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('dialog[open]') && onClose()
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [onClose])
  const [unfolded, setUnfolded] = useState<number[]>([])
  return (
    <aside className="chat__gallery chat__pins" aria-label="Pinned in this session">
      <header className="chat__gallery-head">
        <h3>
          Pinned <span className="chat__count">{pins.length}</span>
        </h3>
        <button type="button" className="btn btn--quiet chat__gallery-close" onClick={onClose} aria-label="Close the pinned messages">
          <Icon name="close" size={16} />
        </button>
      </header>
      <Secret label="Pinned">
        <ol className="chat__pins-list">
          {pins.map((p) => {
            const long = p.text.length > 360 || p.text.split('\n').length > 7
            const all = unfolded.includes(p.step)
            return (
              <li key={p.step} className={`chat__pinned chat__pinned--${p.kind}`}>
                <div className="chat__pinned-head">
                  <span className="chat__pinned-who">{p.kind === 'you' ? 'You' : 'Agent'}</span>
                  <time>{when(p.t)}</time>
                  <button type="button" className="pin pin--on" onClick={() => onUnpin(p)} title="Unpin it">
                    <Icon name="pin" size={14} />
                    <span className="sr-only">Unpin it</span>
                  </button>
                </div>
                <div className={`chat__pinned-body${long && !all ? ' is-folded' : ''}`}>{p.kind === 'you' ? <p className="chat__text">{p.text}</p> : <Markdown text={p.text} />}</div>
                <div className="chat__pinned-actions">
                  <button type="button" className="chat__pinned-link" onClick={() => onGo(p.step)}>
                    Show where
                  </button>
                  {long && (
                    <button type="button" className="chat__pinned-link" aria-expanded={all} onClick={() => setUnfolded(all ? unfolded.filter((s) => s !== p.step) : [...unfolded, p.step])}>
                      {all ? 'Show less' : 'Read all'}
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      </Secret>
    </aside>
  )
}

function Lightbox({ shown, pictures, onShow, onClose }: { shown: Shown; pictures: Picture[]; onShow: (s: Shown) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  // Previous and next through the session's pictures, by button or the arrow keys.
  const at = pictures.findIndex((p) => p.src === shown.src)
  const prev = at > 0 ? pictures[at - 1] : null
  const next = at >= 0 && at < pictures.length - 1 ? pictures[at + 1] : null
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && prev) onShow(prev)
      else if (e.key === 'ArrowRight' && next) onShow(next)
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [prev, next, onShow])
  return (
    <dialog className="chat__lightbox" ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current.close()} aria-label={shown.caption}>
      <img src={shown.src} alt={shown.caption} />
      <p className="chat__lightbox-foot">
        <span>{shown.caption}</span>
        {pictures.length > 1 && at >= 0 && (
          <>
            <button type="button" className="btn btn--quiet" disabled={!prev} onClick={() => prev && onShow(prev)} aria-label="Previous image">
              <Icon name="back" size={16} />
            </button>
            <span className="chat__lightbox-at">
              {at + 1} / {pictures.length}
            </span>
            <button type="button" className="btn btn--quiet" disabled={!next} onClick={() => next && onShow(next)} aria-label="Next image">
              <Icon name="arrow" size={16} />
            </button>
          </>
        )}
        <a className="btn btn--quiet" href={shown.src} target="_blank" rel="noreferrer">
          Open in a tab
        </a>
        <button type="button" className="btn btn--quiet" onClick={() => ref.current?.close()}>
          Close
        </button>
      </p>
    </dialog>
  )
}
