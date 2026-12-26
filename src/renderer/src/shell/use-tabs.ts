import { useCallback, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { tabChanges, type TabChange } from '../../../domain/tab-changes'
import { activeTab, entryOf, newTabs, noteView, type TabsState } from '../../../domain/tabs'
import { readView, startView } from './screen-view'
import { discardEverything, everythingWritten, writeEverything } from './unsaved'

/** The tabs, and the one way to change what is in front. `stuck` says a change waits for words that could not be saved. */
export function useTabs() {
  const [tabs, setTabs] = useState<TabsState>(newTabs)
  const latest = useRef(tabs)
  const [stuck, setStuck] = useState<{ again: () => void } | null>(null)

  const put = useCallback((next: TabsState): void => {
    if (next === latest.current) return
    latest.current = next
    setTabs(next)
  }, [])

  /** Something about the tabs that is not a move to another screen: new paths, another order. */
  const adjust = useCallback((change: TabChange): void => put(change(latest.current)), [put])

  const go = useMemo(() => {
    const run = tabChanges({
      state: () => latest.current,
      put,
      leave: (change) => flushSync(() => {
        const { scroll, view } = readView()
        const next = change(noteView(latest.current, scroll, view))
        startView(entryOf(activeTab(next)).view)
        put(next)
        setStuck(null)
      }),
      write: writeEverything,
      blocked: (change) => setStuck({ again: () => { discardEverything(); setStuck(null); void run(change) } }),
    })
    return run
  }, [put])

  /** Another folder: its own tabs, with nothing of the old ones. */
  const replace = useCallback((next: TabsState): void => {
    startView(entryOf(activeTab(next)).view)
    setStuck(null)
    put(next)
  }, [put])

  const clearStuck = useCallback((): void => { if (everythingWritten()) setStuck(null) }, [])

  return { tabs, latest, go, adjust, replace, stuck, clearStuck }
}
