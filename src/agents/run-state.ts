import type { ConnectionKind } from '../shared/helpers'
import type { PendingRequest } from '../shared/runs'
import type { RunStartResult } from './run-types'

/** A run Karto is attached to right now, whatever the adapter. Runs that are only stored are not here. */
export interface LiveRun {
  runId: string
  helperId: string
  adapter: ConnectionKind
  interruptRequested: boolean
  /** Asks the agent to stop. Resolves once the request was sent, not when the run has ended. */
  interrupt: () => Promise<RunStartResult>
  /** Sends the user's answer to a waiting request. Throws when it could not be sent. */
  answer: (pending: PendingRequest, decision: 'accept' | 'decline', answers?: Record<string, string>) => void
  /** Ends the agent process at once. */
  stop: () => void
}

export const runState: {
  live: Map<string, LiveRun>
  recovered: Set<string>
  /** The scheduler runs one pass at a time, so two passes never start the same queued run. */
  pumping: Promise<unknown>
} = {
  live: new Map<string, LiveRun>(),
  recovered: new Set<string>(),
  pumping: Promise.resolve(),
}

export function resetRunsForTests(): void {
  for (const run of runState.live.values()) run.stop()
  runState.live.clear()
  runState.recovered.clear()
  runState.pumping = Promise.resolve()
}
