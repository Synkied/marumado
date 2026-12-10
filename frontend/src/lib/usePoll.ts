import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from './api'

export type PollState<T> = { data: T | undefined; error: ApiError | Error | null; loading: boolean; refresh: () => Promise<void> }

/** Fetch `path` now and every `ms` while the tab is visible (`background`: hidden too, as often as the browser allows).
    `path` null pauses polling. */
export function usePoll<T>(path: string | null, ms: number, background = false): PollState<T> {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<ApiError | Error | null>(null)
  const [loading, setLoading] = useState(path !== null)
  const tick = useRef(0)
  // The last answer as text: the same answer again keeps the same data, so nothing that reads it renders again.
  const last = useRef('')

  const load = useCallback(async () => {
    if (!path) return
    const mine = ++tick.current
    try {
      const next = await api<T>(path)
      if (mine === tick.current) {
        const text = JSON.stringify(next)
        if (text !== last.current) {
          last.current = text
          setData(next)
        }
        setError(null)
      }
    } catch (e) {
      if (mine === tick.current) setError(e as Error)
    } finally {
      if (mine === tick.current) setLoading(false)
    }
  }, [path])

  useEffect(() => {
    if (!path) return
    setLoading(true)
    load()
    const id = window.setInterval(() => {
      if (background || document.visibilityState === 'visible') load()
    }, ms)
    const onVisible = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [path, ms, load, background])

  return { data, error, loading, refresh: load }
}
