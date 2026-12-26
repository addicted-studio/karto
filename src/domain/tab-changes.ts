/**
 * The one way to another screen: what is not written yet is written to its own file first, one change after
 * another. When that fails the change does not happen and the screen stays, with the words still in it.
 */
import { activeTab, entryOf, type TabsState } from './tabs'
import { sameSelection } from '../shared/selection'

export type TabChange = (state: TabsState) => TabsState

/** The screen in front stays the same one after the change: nothing has to be written for it. */
export function staysPut(before: TabsState, after: TabsState): boolean {
  if (before.active !== after.active) return false
  const [from, to] = [activeTab(before), activeTab(after)]
  return from.index === to.index && sameSelection(entryOf(from).at, entryOf(to).at)
}

export interface TabChangesHost {
  state: () => TabsState
  /** The screen in front stays: only the tabs around it are new. */
  put: (next: TabsState) => void
  /** Leaves the screen in front, at once: nothing may be typed between the last save and this. */
  leave: (change: TabChange) => void
  /** Writes what is unsaved; false when something could not be. */
  write: () => Promise<boolean>
  /** The change did not happen; it is kept for when the person lets the words go. */
  blocked: (change: TabChange) => void
}

export function tabChanges(host: TabChangesHost): (change: TabChange) => Promise<boolean> {
  let queue: Promise<unknown> = Promise.resolve()
  let waiting = 0
  /** True when there is nothing left to do. */
  const small = (change: TabChange): boolean => {
    const next = change(host.state())
    if (next === host.state()) return true
    if (!staysPut(host.state(), next)) return false
    host.put(next)
    return true
  }
  return (change) => {
    if (waiting === 0 && small(change)) return Promise.resolve(true)
    waiting += 1
    const run = async (): Promise<boolean> => {
      try {
        // Asked again here: the changes before this one may have moved things.
        if (small(change)) return true
        if (!(await host.write())) {
          host.blocked(change)
          return false
        }
        host.leave(change)
        return true
      } finally {
        waiting -= 1
      }
    }
    const result = queue.then(run)
    queue = result.catch(() => undefined)
    return result
  }
}
