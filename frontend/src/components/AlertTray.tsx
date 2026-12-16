import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { inDesktop } from '../lib/desktop'
import { ago } from '../lib/format'
import { useHub } from '../lib/hub'
import { useMachines } from '../lib/machines'
import { canNotify, useNotifyPreference } from '../lib/notify'
import { go, moduleHref } from '../lib/route'
import { Secret } from '../lib/streaming'
import type { SecurityAlert, SecurityAlerts } from '../lib/types'
import { Icon } from './Icon'
import { copy } from './Terminal'
import './alertTray.css'

const KIND: Record<SecurityAlert['kind'], string> = {
  process: 'Process',
  port: 'Port',
  connection: 'Connection',
  login: 'Login',
  change: 'File change',
}

/** How many "needs you" alerts the tray lists before pointing to the full page. */
const TRAY_NEEDS = 5

const unread = (data?: SecurityAlerts) => (data?.alerts ?? []).filter((a) => !a.read && !a.dismissed)

/** Read or dismiss security alerts (all open ones without ids), then refresh what the hub shows. */
async function markAlerts(action: 'read' | 'dismiss', ids?: number[]) {
  await api<SecurityAlerts>('security/alerts', {
    method: 'POST',
    json: ids ? { action, ids } : { action },
  })
}

/** The status light in the top bar, opening the alert tray: what needs you now, then what the security watch saw
    happen (suspect processes, ports that opened, logins, changed files). Opening the tray marks those read. */
export function AlertTray() {
  const { alerts, system, error, securityAlerts, refreshSecurityAlerts } = useHub()
  const { currentMachine } = useMachines()
  const [open, setOpen] = useState(false)
  // What was unread when the tray opened stays marked as new until it closes.
  const [fresh, setFresh] = useState<Set<number>>(new Set())
  const ref = useRef<HTMLDivElement>(null)
  useSecurityNotifications(securityAlerts)

  const newSecurity = unread(securityAlerts)
  const count = alerts.length + newSecurity.length
  // Read or not, a high alert keeps the light orange until it is dismissed.
  const high = (securityAlerts?.alerts ?? []).filter((a) => a.severity === 'high' && !a.dismissed).length
  const offline = !!error && !system
  const label = offline
    ? currentMachine && !currentMachine.local
      ? `${currentMachine.name} unreachable`
      : 'Backend offline'
    : count
      ? `${count} ${count === 1 ? 'thing needs' : 'things need'} you`
      : high
        ? `${high} security alert${high > 1 ? 's are' : ' is'} open`
        : 'All clear'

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

  const toggle = () => {
    if (open) return setOpen(false)
    const ids = newSecurity.map((a) => a.id)
    setFresh(new Set(ids))
    setOpen(true)
    if (ids.length) void markAlerts('read', ids).then(refreshSecurityAlerts, () => {})
  }
  const follow = (href: string) => {
    setOpen(false)
    go(href)
  }

  return (
    <div className="tray" ref={ref}>
      <button className={`badge${count || high || offline ? ' badge--alert' : ''}`} type="button" aria-expanded={open} aria-haspopup="dialog" aria-label={label} onClick={toggle}>
        <span className="badge__dot" aria-hidden="true" />
        <span className="badge__caption">{offline ? 'offline' : count ? `${count} ${count === 1 ? 'needs' : 'need'} you` : high ? `${high} alert${high > 1 ? 's' : ''}` : 'all clear'}</span>
        {/* The one thing announced as it changes; the sheets themselves stay quiet while they refresh. */}
        <span className="sr-only" aria-live="polite">
          {label}
        </span>
      </button>
      {open && (
        <div className="tray__panel" role="dialog" aria-label="Alerts">
          {(offline || alerts.length > 0) && (
            <section className="tray__section">
              <header className="tray__head">
                <h2 className="tray__title">{offline ? label : 'Needs you'}</h2>
              </header>
              {alerts.length > 0 && (
                <ul className="list list--compact">
                  {alerts.slice(0, TRAY_NEEDS).map((a) => (
                    <li key={a.id}>
                      <button className="row row--button tray__row" type="button" onClick={() => follow(a.href)}>
                        <span className="row__lamp row__lamp--fault" role="img" aria-label="needs you" />
                        <span className="row__main">
                          {a.title}
                          <span className="row__sub">{a.detail}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                  {alerts.length > TRAY_NEEDS && (
                    <li className="tray__more">
                      <a href="#/alerts" onClick={() => setOpen(false)}>
                        and {alerts.length - TRAY_NEEDS} more
                      </a>
                    </li>
                  )}
                </ul>
              )}
            </section>
          )}
          <SecurityAlertList data={securityAlerts} fresh={fresh} onChange={refreshSecurityAlerts} onFollow={() => setOpen(false)} compact />
          <a className="tray__link tray__foot" href="#/alerts" onClick={() => setOpen(false)}>
            All alerts
          </a>
        </div>
      )}
    </div>
  )
}

/** The security watch's alerts, newest first, each opening to what it means and a command to look into it. */
export function SecurityAlertList({
  data,
  fresh,
  onChange,
  onFollow,
  compact = false,
}: {
  data?: SecurityAlerts
  fresh?: Set<number>
  onChange: () => Promise<void> | void
  onFollow?: () => void
  compact?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const items = (data?.alerts ?? []).filter((a) => !a.dismissed)
  const act = async (action: 'read' | 'dismiss', ids?: number[]) => {
    setBusy(true)
    try {
      await markAlerts(action, ids)
      await onChange()
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="tray__section">
      <header className="tray__head">
        <h2 className="tray__title">Security{items.length ? ` · ${items.length}` : ''}</h2>
        {items.length > 1 && (
          <button className="tray__link" type="button" onClick={() => act('dismiss')} disabled={busy}>
            Clear all
          </button>
        )}
        <a className="tray__link" href={moduleHref('security')} onClick={onFollow}>
          Audit
        </a>
      </header>
      {!data ? (
        <p className="tray__note">Reading the security watch…</p>
      ) : items.length === 0 ? (
        <p className="tray__note">Nothing suspect seen: no odd processes, new open ports, unknown logins or changed startup files.</p>
      ) : (
        <ul className={`list tray__alerts${compact ? ' tray__alerts--compact' : ''}`}>
          {items.map((a) => (
            <AlertRow key={a.id} alert={a} isNew={!!fresh?.has(a.id) || !a.read} busy={busy} onDismiss={() => act('dismiss', [a.id])} />
          ))}
        </ul>
      )}
      {data && !data.can_read_logins && <p className="tray__note">SSH logins can’t be read on this machine (no auth.log or journal), so they aren’t watched.</p>}
    </section>
  )
}

function AlertRow({ alert: a, isNew, busy, onDismiss }: { alert: SecurityAlert; isNew: boolean; busy: boolean; onDismiss: () => void }) {
  const [copied, setCopied] = useState(false)
  const lamp = a.severity === 'high' ? ' row__lamp--fault' : a.severity === 'medium' ? ' tray__lamp--medium' : ''
  return (
    <li className={`tray__alert${isNew ? ' tray__alert--new' : ''}`}>
      <details>
        <summary className="row">
          <span className={`row__lamp${lamp}`} role="img" aria-label={a.severity} />
          <span className="row__main">
            {a.title}
            <span className="row__sub">
              {KIND[a.kind]} · {ago(a.last_at)}
              {a.count > 1 && a.kind !== 'login' ? ` · ${a.count} times` : ''}
              {isNew && <span className="tray__new"> · new</span>}
            </span>
          </span>
        </summary>
        <div className="tray__body">
          <p>{a.detail}</p>
          {a.command && (
            <div className="sec__command">
              <pre className="mono">
                <Secret label="Command">{a.command}</Secret>
              </pre>
              <button
                className="chip"
                type="button"
                onClick={() => {
                  copy(a.command)
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), 1500)
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          )}
          <p className="tray__when">First seen {ago(a.first_at)}</p>
        </div>
      </details>
      <button className="tool tray__dismiss" type="button" onClick={onDismiss} disabled={busy} title="Dismiss">
        <Icon name="close" size={16} />
        <span className="sr-only">Dismiss {a.title}</span>
      </button>
    </li>
  )
}

/** A notification for each new high alert while you look elsewhere, if notifications are on in this browser. The
    desktop app does its own notifying, from the tray. */
function useSecurityNotifications(data?: SecurityAlerts) {
  const [on] = useNotifyPreference()
  const seen = useRef<Set<number> | null>(null)
  useEffect(() => {
    if (!data) return
    const before = seen.current
    seen.current = new Set(data.alerts.map((a) => a.id))
    // The first listing only sets what is known: those were there before this page opened.
    if (!before || inDesktop || !on || !canNotify() || Notification.permission !== 'granted') return
    if (document.visibilityState === 'visible' && document.hasFocus()) return
    for (const a of data.alerts) {
      if (before.has(a.id) || a.read || a.dismissed || a.severity !== 'high') continue
      const n = new Notification(`${KIND[a.kind] ?? 'Alert'}: ${a.title}`, {
        body: a.detail,
        tag: `marumado:security:${a.id}`,
      })
      n.onclick = () => {
        window.focus()
        go('#/alerts')
        n.close()
      }
    }
  }, [data, on])
}
