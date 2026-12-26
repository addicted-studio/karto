/**
 * A task's whole story for the window: the lines in its own history (signed by whoever made the change) and
 * the changes Karto saw happen outside it, in one list by time.
 */
import { useEffect, useState } from 'react'
import type { HistoryEntry, TaskSnapshot } from '../../../shared/workspace'
import { useWorkspaceActions } from './context'

export type Observed = Record<string, HistoryEntry[]>

/** What Karto saw change outside it, read again whenever the folder's tasks change. */
export function useObserved(): Observed {
  const workspace = useWorkspaceActions()
  const [observed, setObserved] = useState<Observed>({})
  useEffect(() => {
    let alive = true
    void window.flow?.taskObserved().then((next) => {
      if (alive && next) setObserved(next)
    }).catch(() => undefined)
    return () => {
      alive = false
    }
  }, [workspace.snapshot])
  return observed
}

export function storyOf(task: TaskSnapshot, observed: Observed): HistoryEntry[] {
  return [...(task.history ?? []), ...(observed[task.id] ?? [])]
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => left.entry.stamp.localeCompare(right.entry.stamp) || left.index - right.index)
    .map((item) => item.entry)
}

/** Who made the task and who touched it last, for a line under its title; null parts are left out by the caller. */
export function hands(task: TaskSnapshot, observed: Observed): { madeBy: string | null; lastBy: string | null; lastAt: string | null } {
  const story = storyOf(task, observed)
  const made = story.find((entry) => entry.what === 'created')
  const last = story[story.length - 1]
  return { madeBy: made?.who ?? task.createdBy ?? null, lastBy: last && last.what !== 'created' ? last.who : null, lastAt: last && last.what !== 'created' ? last.stamp : null }
}
