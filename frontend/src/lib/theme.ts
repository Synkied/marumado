import { useSyncExternalStore } from 'react'

/** The themes tokens.css paints: `auto` follows the system between Paper and Graphite. The pick is per browser. */
export const THEMES = [
  { id: 'auto', label: 'Match system', scheme: null, swatch: ['#e7e5e0', '#1b1b1a'] },
  { id: 'paper', label: 'Paper', scheme: 'light', swatch: ['#e7e5e0', '#f4f3f0'] },
  { id: 'sand', label: 'Sand', scheme: 'light', swatch: ['#ebe4d6', '#f7f2e8'] },
  { id: 'sage', label: 'Sage', scheme: 'light', swatch: ['#dde2da', '#eff1ec'] },
  { id: 'graphite', label: 'Graphite', scheme: 'dark', swatch: ['#1b1b1a', '#262624'] },
  { id: 'midnight', label: 'Midnight', scheme: 'dark', swatch: ['#131722', '#1c2130'] },
  { id: 'black', label: 'Black', scheme: 'dark', swatch: ['#000000', '#121211'] },
] as const

export type ThemeId = (typeof THEMES)[number]['id']

// index.html reads the same key before the first paint: keep the two in step.
const KEY = 'marumado.theme'
const dark = () => window.matchMedia('(prefers-color-scheme: dark)')
const subs = new Set<() => void>()

function stored(): ThemeId {
  try {
    const v = localStorage.getItem(KEY)
    return THEMES.some((t) => t.id === v) ? (v as ThemeId) : 'auto'
  } catch {
    return 'auto'
  }
}

let current: ThemeId = stored()

/** Paint `id` on <html>: data-theme names it, data-scheme says light or dark (tokens.css), and the browser's own
    chrome (theme-color, scroll bars) follows. */
function apply(id: ThemeId) {
  const theme = THEMES.find((t) => t.id === id) ?? THEMES[0]
  const scheme = theme.scheme ?? (dark().matches ? 'dark' : 'light')
  const resolved = theme.scheme ? theme.id : scheme === 'dark' ? 'graphite' : 'paper'
  const root = document.documentElement
  root.dataset.theme = resolved
  root.dataset.scheme = scheme
  const ground = getComputedStyle(root).getPropertyValue('--ground').trim()
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.removeAttribute('media')
    if (ground) meta.content = ground
  }
}

/** Keep the theme painted, and in step with the system while it is `auto` and with other tabs' picks. */
export function watchTheme() {
  apply(current)
  dark().addEventListener('change', () => current === 'auto' && apply(current))
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return
    current = stored()
    apply(current)
    subs.forEach((f) => f())
  })
}

export function setTheme(id: ThemeId) {
  current = id
  try {
    localStorage.setItem(KEY, id)
  } catch {
    // private window or blocked storage: the theme holds for this visit only
  }
  apply(id)
  subs.forEach((f) => f())
}

export function useTheme(): ThemeId {
  return useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => current,
  )
}
