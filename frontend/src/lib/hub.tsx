import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { agentHref, agentKey, nameOf, sourceLabel, sourceOf, sourceQuery } from './agents'
import { api, ApiError } from './api'
import { daysSince, PUSH_GRACE_DAYS } from './growth'
import type { MachineId } from './api'
import { useMachines } from './machines'
import { moduleHref } from './route'
import type { Agent, Agents, Docker, HistoryPoint, Machine, Plan, Port, Project, QueuedStep, SecurityAlerts, SecurityAudit, Skill, System, Task, UsageReport } from './types'
import { usePoll } from './usePoll'
import { activity, atWork } from './work'

export type Alert = {
  id: string
  module: ModuleId
  title: string
  detail: string
  /** hash route that resolves it */
  href: string
  /** the machine `href` is on, when it isn't the one on screen: switch to it before following the link */
  machine?: MachineId
}

export type ModuleId = 'projects' | 'machine' | 'urls' | 'ports' | 'docker' | 'processes' | 'agents' | 'tasks' | 'momentum' | 'skills' | 'machines' | 'security' | 'usage' | 'rhythm'

/** The modules about a machine: they follow the machine picker. The others are about your work, and live on this
    Marumado (the hub you opened) whichever machine the picker shows. */
export const MACHINE_MODULES: ModuleId[] = ['machine', 'processes', 'ports', 'docker', 'security']
export const isMachineModule = (id: ModuleId) => MACHINE_MODULES.includes(id)

/** A plan's step whose turn has come and that waits for your go; `agent`: the one it is next for (none when it starts
    a new agent). */
export type Ask = { step: QueuedStep; agent?: Agent }

/** What waits on you from the agents: an agent's question or approval, or a plan's step waiting for your go. */
export type NeedsYou = { waiting: Agent[]; asks: Ask[]; count: number }

function needsYou(agents?: Agents, plans?: Plan[]): NeedsYou {
  const every = agents?.agents ?? []
  const waiting = every.filter((a) => a.kind !== 'terminal' && a.status === 'blocked')
  const asks: Ask[] = every.flatMap((a) => (a.queued ?? []).filter((q) => q.asking).map((step) => ({ step, agent: a })))
  const listed = new Set(asks.map((x) => x.step.id))
  for (const p of plans ?? [])
    for (const t of p.steps)
      if (p.asking.includes(t.id) && !listed.has(t.id)) asks.push({ step: { id: t.id, title: t.title, plan: p.id, asking: true } })
  return { waiting, asks, count: waiting.length + asks.length }
}

/** The browser's time zone, which days of usage are counted in. */
export const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

type Hub = {
  system?: System
  history: HistoryPoint[]
  projects?: Project[]
  ports?: Port[]
  docker?: Docker
  security?: SecurityAudit
  /** what the security watch saw happen, for the alert tray */
  securityAlerts?: SecurityAlerts
  usage?: UsageReport
  agents?: Agents
  tasks?: Task[]
  plans?: Plan[]
  needsYou: NeedsYou
  skills?: Skill[]
  alerts: Alert[]
  error: ApiError | Error | null
  refreshProjects: () => void
  refreshDocker: () => void
  refreshSecurity: () => Promise<void>
  refreshSecurityAlerts: () => Promise<void>
  refreshUsage: () => Promise<void>
  refreshSkills: () => void
  refreshAgents: () => Promise<void>
  /** Close an agent's or terminal's pane. It leaves the list at once, and comes back if Herdr refuses (then this throws). */
  closeAgent: (a: Agent) => Promise<void>
  /** A pane just opened: listed at once, as the shell it starts as, until Herdr's own listing has it. */
  agentOpened: (made: { pane_id: string; source?: number; name?: string; cwd?: string }) => void
  refreshTasks: () => void
  refreshPlans: () => void
}

/** The agents as last listed, with what was just opened or closed here and that listing doesn't show yet. */
function withChanges(agents: Agents | undefined, opened: Agent[], closing: string[]): Agents | undefined {
  if (!agents || (!opened.length && !closing.length)) return agents
  const listed = new Set(agents.agents.map(agentKey))
  return { ...agents, agents: [...agents.agents, ...opened.filter((a) => !listed.has(agentKey(a)))].filter((a) => !closing.includes(agentKey(a))) }
}

const HubContext = createContext<Hub | null>(null)

const HISTORY_SECONDS = 30 * 60
export const DISK_BUDGET = 90
export const MEM_BUDGET = 92
export const CPU_BUDGET = 90

/** Something wrong on a machine, read from its summary and digest; `module` is where to look on that machine. */
export type Issue = { id: string; module: ModuleId; title: string; detail: string }

/** What needs attention on a machine that isn't on screen (the one on screen has the full alerts). */
export function machineIssues(m: Machine): Issue[] {
  const out: Issue[] = []
  const s = m.summary
  if (s?.disk && s.disk.percent >= DISK_BUDGET) {
    out.push({ id: 'disk', module: 'machine', title: `Disk ${s.disk.mount} is ${Math.round(s.disk.percent)}% full`, detail: `Above the ${DISK_BUDGET}% budget` })
  }
  if (s && s.memory >= MEM_BUDGET) {
    out.push({ id: 'mem', module: 'machine', title: `Memory at ${Math.round(s.memory)}%`, detail: `Above the ${MEM_BUDGET}% budget` })
  }
  // Its agents are listed here as a source of this Marumado's (Agents), so they raise their alerts here already.
  const o = m.overview
  for (const u of o?.urls.down ?? []) {
    out.push({ id: `url:${u.id}`, module: 'urls', title: `${u.name} (live) is down`, detail: u.detail })
  }
  for (const name of o?.docker.unhealthy ?? []) {
    out.push({ id: `ctr:${name}`, module: 'docker', title: `${name} is unhealthy`, detail: 'Container health check failing' })
  }
  return out
}

/** Where an issue from `machineIssues` is resolved, once its machine is on screen. */
export function issueHref(module: ModuleId, _id: string): string {
  return moduleHref(module)
}

/** The machines not on screen: unreachable, or with something that needs you (see the home view). */
function machineAlerts(machines: Machine[] = [], current: MachineId): Alert[] {
  const out: Alert[] = []
  for (const m of machines) {
    if (m.state === 'down') {
      out.push({ id: `machine:${m.id}`, module: 'machines', title: `${m.name} is unreachable`, detail: m.error || 'No answer', href: '#/m/machines' })
    }
    if (m.id === current) continue
    for (const i of machineIssues(m)) {
      out.push({ id: `machine:${m.id}:${i.id}`, module: 'machines', title: `${m.name}: ${i.title}`, detail: i.detail, href: issueHref(i.module, i.id), machine: m.id })
    }
  }
  return out
}

function deriveAlerts(system?: System, history: HistoryPoint[] = [], projects?: Project[], docker?: Docker, agents?: Agents, tasks?: Task[], security?: SecurityAudit): Alert[] {
  const out: Alert[] = []
  for (const p of projects ?? []) {
    const latest = p.status.online.latest
    if (p.online_url && latest && !latest.ok) {
      out.push({
        id: `url:${p.id}`,
        module: 'urls',
        title: `${p.name} (live) is down`,
        detail: latest.status_code ? `HTTP ${latest.status_code}` : latest.error.split(':')[0] || 'No response',
        href: '#/m/urls',
      })
    }
  }
  if (system) {
    for (const d of system.disks) {
      if (d.percent >= DISK_BUDGET) {
        out.push({ id: `disk:${d.mount}`, module: 'machine', title: `Disk ${d.mount} is ${Math.round(d.percent)}% full`, detail: `Above the ${DISK_BUDGET}% budget`, href: '#/m/machine' })
      }
    }
    if (system.memory.percent >= MEM_BUDGET) {
      out.push({ id: 'mem', module: 'machine', title: `Memory at ${Math.round(system.memory.percent)}%`, detail: `Above the ${MEM_BUDGET}% budget`, href: '#/m/machine' })
    }
    // CPU only counts when it stays high for the last 30 seconds.
    const recent = history.filter((h) => h.t > system.time - 30)
    if (recent.length >= 10 && recent.every((h) => h.cpu >= CPU_BUDGET)) {
      out.push({ id: 'cpu', module: 'machine', title: `CPU above ${CPU_BUDGET}% for 30s`, detail: `${Math.round(system.cpu.percent)}% now`, href: moduleHref('processes') })
    }
  }
  for (const a of agents?.agents ?? []) {
    if (a.status === 'blocked') {
      const where = a.cwd.split('/').filter(Boolean).pop() || a.cwd
      const on = sourceLabel(agents, a)
      out.push({ id: `agent:${agentKey(a)}`, module: 'agents', title: `${nameOf(a)} in ${where}${on ? ` on ${on}` : ''} is waiting for you`, detail: a.title || 'Open the question and choose a response', href: agentHref(a) })
    }
  }
  // With one source, an unreachable Herdr is the Agents module being off, not an alarm. With several, one that drops is news.
  const sources = agents?.sources ?? []
  if (sources.length > 1) {
    for (const s of sources.filter((x) => !x.available)) {
      out.push({ id: `source:${s.id}`, module: 'agents', title: `Agents on ${s.name} can't be reached`, detail: s.error || 'Herdr is not answering', href: '#/m/agents/sources' })
    }
  }
  for (const t of tasks ?? []) {
    if (t.state === 'failed') {
      out.push({ id: `task:${t.id}`, module: 'tasks', title: `Task “${t.title}” failed`, detail: 'Open it to see why, then assign it again or move it back to do', href: `#/m/tasks/${t.id}` })
    }
  }
  // A project marked "push" that hasn't moved, with no agent on it either, is a promise slipping.
  for (const p of projects ?? []) {
    const days = daysSince(p.detected.last_commit_at)
    const work = activity(p, tasks, agents)
    if (p.kind === 'project' && p.focus === 'push' && days != null && days > PUSH_GRACE_DAYS && !atWork(work)) {
      out.push({
        id: `push:${p.id}`,
        module: 'projects',
        title: `${p.name} is marked push but hasn't moved`,
        detail: `No commit for ${days} days${work.open ? '' : ', and no next task'}`,
        href: work.open ? `#/m/projects/${p.id}` : `#/m/projects/${p.id}/next`,
      })
    }
  }
  for (const c of docker?.containers ?? []) {
    if (c.health === 'unhealthy') {
      out.push({ id: `ctr:${c.id}`, module: 'docker', title: `${c.name} is unhealthy`, detail: c.image, href: moduleHref('docker') })
    }
  }
  // Only what is serious and not accepted: the rest waits on the Security tab for when you look.
  for (const f of security?.findings ?? []) {
    if (f.severity === 'high' && !f.accepted) {
      out.push({ id: `sec:${f.id}`, module: 'security', title: f.title, detail: f.action, href: moduleHref('security') })
    }
  }
  return out
}

export function HubProvider({ children }: { children: ReactNode }) {
  const { machines, current } = useMachines()
  const system = usePoll<System>('system', 2000)
  const projects = usePoll<Project[]>('projects', 10000)
  const ports = usePoll<Port[]>('ports', 5000)
  const docker = usePoll<Docker>('docker', 5000)
  const security = usePoll<SecurityAudit>('security', 60000)
  // Kept up while the tab is hidden too, so a high alert can raise a notification (components/AlertTray.tsx).
  const securityAlerts = usePoll<SecurityAlerts>('security/alerts', 10000, true)
  // Days are the browser's: the backend sums each UTC hour into the day it falls on here.
  const usage = usePoll<UsageReport>(`usage?tz=${encodeURIComponent(TIME_ZONE)}`, 60000)
  // Agents keep being asked while the tab is hidden, so it can tell you when one needs you (lib/notify.ts).
  const listing = usePoll<Agents>('agents', 4000, true)
  const refreshAgents = listing.refresh
  // Listing takes a while where Herdr is in a VM or on another machine: what you open or close here shows right away,
  // until a listing asked for after it has answered.
  const [opened, setOpened] = useState<Agent[]>([])
  const [closing, setClosing] = useState<string[]>([])
  const agents = { data: useMemo(() => withChanges(listing.data, opened, closing), [listing.data, opened, closing]) }
  const closeAgent = useCallback(
    async (a: Agent) => {
      const key = agentKey(a)
      setClosing((all) => [...all, key])
      const settle = () => setClosing((all) => all.filter((k) => k !== key))
      try {
        await api(`agents/${encodeURIComponent(a.pane_id)}/close?${sourceQuery(sourceOf(a))}`, { method: 'POST' })
      } catch (err) {
        settle()
        throw err
      }
      void refreshAgents().then(settle)
    },
    [refreshAgents],
  )
  const agentOpened = useCallback<Hub['agentOpened']>(
    (made) => {
      const source = made.source ?? 0
      const row: Agent = {
        pane_id: made.pane_id, source, name: made.name ?? '', kind: 'terminal', status: 'unknown', title: '', cwd: made.cwd ?? '',
        workspace: '', workspace_id: made.pane_id.split(':')[0], focused: false,
      }
      setOpened((all) => [...all, row])
      void refreshAgents().then(() => setOpened((all) => all.filter((a) => a !== row)))
    },
    [refreshAgents],
  )
  const skills = usePoll<Skill[]>('skills', 30000)
  const tasks = usePoll<Task[]>('tasks', 5000)
  const plans = usePoll<Plan[]>('plans', 4000)
  const [history, setHistory] = useState<HistoryPoint[]>([])
  const lastT = useRef(0)

  useEffect(() => {
    api<HistoryPoint[]>('system/history')
      .then((pts) => {
        setHistory(pts.slice(-HISTORY_SECONDS / 2))
        lastT.current = pts.length ? pts[pts.length - 1].t : 0
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    const s = system.data
    if (!s || s.time <= lastT.current) return
    lastT.current = s.time
    const point: HistoryPoint = {
      t: s.time,
      cpu: s.cpu.percent,
      mem: s.memory.percent,
      rx: s.net.rx_rate,
      tx: s.net.tx_rate,
      dr: s.disk_io.read_rate,
      dw: s.disk_io.write_rate,
    }
    setHistory((h) => [...h.filter((p) => p.t > s.time - HISTORY_SECONDS), point])
  }, [system.data])

  const alerts = useMemo(
    () => [...deriveAlerts(system.data, history, projects.data, docker.data, agents.data, tasks.data, security.data), ...machineAlerts(machines, current)],
    [system.data, history, projects.data, docker.data, agents.data, tasks.data, security.data, machines, current],
  )

  const needs = useMemo(() => needsYou(agents.data, plans.data), [agents.data, plans.data])

  // One value while nothing in it changes, so what reads the hub renders again only when something did.
  const value = useMemo<Hub>(
    () => ({
      system: system.data,
      history,
      projects: projects.data,
      ports: ports.data,
      docker: docker.data,
      security: security.data,
      securityAlerts: securityAlerts.data,
      usage: usage.data,
      agents: agents.data,
      tasks: tasks.data,
      plans: plans.data,
      needsYou: needs,
      skills: skills.data,
      alerts,
      error: system.error ?? projects.error,
      refreshProjects: projects.refresh,
      refreshDocker: docker.refresh,
      refreshSecurity: security.refresh,
      refreshSecurityAlerts: securityAlerts.refresh,
      refreshUsage: usage.refresh,
      refreshSkills: skills.refresh,
      refreshAgents,
      closeAgent,
      agentOpened,
      refreshTasks: tasks.refresh,
      refreshPlans: plans.refresh,
    }),
    [
      system.data, history, projects.data, ports.data, docker.data, security.data, securityAlerts.data, usage.data, agents.data, tasks.data, plans.data, needs, skills.data, alerts, system.error, projects.error,
      projects.refresh, docker.refresh, security.refresh, securityAlerts.refresh, usage.refresh, skills.refresh, refreshAgents, closeAgent, agentOpened, tasks.refresh, plans.refresh,
    ],
  )
  return <HubContext.Provider value={value}>{children}</HubContext.Provider>
}

export function useHub(): Hub {
  const hub = useContext(HubContext)
  if (!hub) throw new Error('useHub outside HubProvider')
  return hub
}
