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
  // The newest request answered so far. Answers older than it are dropped, but one is kept even when the next request
  // has already left: an answer slower than `ms` would never show otherwise.
  const shown = useRef(0)
  // The last answer as text: the same answer again keeps the same data, so nothing that reads it renders again.
  const last = useRef('')

  const load = useCallback(async () => {
    if (!path) return
    const mine = ++tick.current
    try {
      const next = await api<T>(path)
      if (mine > shown.current) {
        shown.current = mine
        const text = JSON.stringify(next)
        if (text !== last.current) {
          last.current = text
          setData(next)
        }
        setError(null)
      }
    } catch (e) {
      if (mine > shown.current) {
        shown.current = mine
        setError(e as Error)
      }
    } finally {
      if (mine === shown.current) setLoading(false)
    }
  }, [path])

  useEffect(() => {
    // What was asked of another path is no answer to this one.
    shown.current = tick.current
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
