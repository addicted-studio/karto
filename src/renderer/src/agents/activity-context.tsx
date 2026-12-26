import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { ActivitySnapshot, RunDetail } from '../../../shared/runs'

const EMPTY: ActivitySnapshot = { helpers: [], cards: [], pending: null, attention: [], waiting: [], recent: [] }

interface ActivityActions {
  snapshot: ActivitySnapshot
  refresh: () => Promise<void>
  detail: (runId: string) => Promise<RunDetail | null>
}

const ACTIVE_POLL_MS = 700
const AWAY_POLL_MS = 15_000

const ActivityContext = createContext<ActivityActions | null>(null)

export function ActivityProvider(props: { enabled: boolean; children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<ActivitySnapshot>(EMPTY)
  async function refresh(): Promise<void> {
    if (!window.flow) return
    setSnapshot(await window.flow.getActivity())
  }
  useEffect(() => {
    if (!props.enabled || !window.flow) {
      setSnapshot(EMPTY)
      return
    }
    let cancelled = false
    const pull = (): void => {
      void window.flow?.getActivity().then((next) => {
        if (!cancelled) setSnapshot(next)
      }).catch(() => {
        if (!cancelled) setSnapshot(EMPTY)
      })
    }
    pull()
    const stop = window.flow.onRunsChanged(pull)
    // Changes come pushed through runsChanged; the poll only catches what slips past. Often while Karto is the app
    // in use, rarely otherwise: polling a window behind other apps kept the main process busy for nothing.
    let timer: ReturnType<typeof setInterval> | null = null
    const schedule = (): void => {
      if (timer) clearInterval(timer)
      timer = setInterval(pull, document.visibilityState === 'visible' && document.hasFocus() ? ACTIVE_POLL_MS : AWAY_POLL_MS)
    }
    const onBack = (): void => {
      pull()
      schedule()
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    window.addEventListener('focus', onBack)
    window.addEventListener('blur', schedule)
    return () => {
      cancelled = true
      stop()
      if (timer) clearInterval(timer)
      document.removeEventListener('visibilitychange', schedule)
      window.removeEventListener('focus', onBack)
      window.removeEventListener('blur', schedule)
    }
  }, [props.enabled])
  return (
    <ActivityContext.Provider value={{ snapshot, refresh, detail: (runId) => window.flow?.getRun(runId) ?? Promise.resolve(null) }}>
      {props.children}
    </ActivityContext.Provider>
  )
}

export function useActivity(): ActivityActions {
  const value = useContext(ActivityContext)
  if (!value) {
    return { snapshot: EMPTY, refresh: async () => undefined, detail: async () => null }
  }
  return value
}
