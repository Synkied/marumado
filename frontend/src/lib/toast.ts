import { useSyncExternalStore } from 'react'

/** A short note at the foot of the page that something happened, with Undo when it can be taken back. Undo replaces
    a confirmation for what is easy to restore (archiving): the action happens at once, and the note gives it back. */
export type Toast = {
  id: number
  text: string
  /** takes the action back; the note says so, or why it couldn't */
  undo?: () => Promise<unknown> | void
  tone?: 'error'
}

export const TOAST_MS = 7000

let toasts: Toast[] = []
let next = 1
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

export function toast(t: Omit<Toast, 'id'>): number {
  const id = next++
  // Three at most: a burst of actions keeps only its latest notes.
  toasts = [...toasts.slice(-2), { ...t, id }]
  emit()
  return id
}

export function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id)
  emit()
}

/** Run a note's Undo once: it goes away, and a failure says so in its place. */
export async function undo(id: number) {
  const t = toasts.find((x) => x.id === id)
  if (!t?.undo) return
  dismiss(id)
  try {
    await t.undo()
  } catch (err) {
    toast({ text: `Couldn't undo it: ${err instanceof Error ? err.message : String(err)}`, tone: 'error' })
  }
}

/** The latest note that can still be undone, for ⌘Z / Ctrl+Z. */
export const lastUndoable = () => [...toasts].reverse().find((t) => t.undo)?.id

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => toasts,
  )
}
