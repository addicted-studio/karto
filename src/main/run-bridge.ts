import {
  acceptProposal,
  answerRun,
  attachResult,
  interruptRun,
  leaveRun,
  listRuns,
  pendingForVault,
  pumpQueue,
  readRunDetail,
  recoverAbandonedRuns,
  rejectProposal,
  runsAndPending,
  startRun,
} from '../agents/run-loop'
import type { RunDeps, RunStartResult } from '../agents/run-types'
import { settleProposals } from '../agents/run-review'
import { shellPathReady } from './shell-path'

const settled = new Set<string>()

/** Marks runs lost in a crash as unknown, clears old suggestions once per folder, then lets queued runs start where there is room. */
export function recoverRuns(deps: RunDeps): void {
  recoverAbandonedRuns(deps.vaultRoot, deps.supportDirectory)
  // Old suggestions that no longer need the person leave Home: written where the rules allow, closed where stale.
  if (!settled.has(deps.vaultRoot)) {
    settled.add(deps.vaultRoot)
    try {
      settleProposals(deps)
    } catch {
      // Left as they are; the next start tries again.
    }
  }
  // Queued Codex runs need the login shell PATH in a packaged app, as Start does.
  void shellPathReady().then(() => pumpQueue(deps))
}

/**
 * What the activity panel shows. Lost runs are marked once, as before; the queue is looked at no more than every
 * fifteen seconds from here, because each look reads every task in the folder. Starting, finishing and changing
 * a task already wake the queue on their own; this is only the backstop.
 */
const BACKSTOP_PUMP_MS = 15_000
let backstopPumpAt = 0
export function activityRuns(deps: RunDeps) {
  recoverAbandonedRuns(deps.vaultRoot, deps.supportDirectory)
  const now = Date.now()
  if (now - backstopPumpAt >= BACKSTOP_PUMP_MS || now < backstopPumpAt) {
    backstopPumpAt = now
    void shellPathReady().then(() => pumpQueue(deps))
  }
  return runsAndPending(deps.vaultRoot, deps.supportDirectory)
}

export function listStoredRuns(vaultRoot: string, supportDirectory: string) {
  return listRuns(vaultRoot, supportDirectory)
}

export function getRunDetail(deps: RunDeps, runId: string) {
  return readRunDetail(deps.vaultRoot, deps.supportDirectory, runId)
}

export function pendingRequest(vaultRoot: string, supportDirectory: string) {
  return pendingForVault(vaultRoot, supportDirectory)
}

export function startStoredRun(deps: RunDeps, input: { taskId: string; helperId: string; contextPaths: string[] }): Promise<RunStartResult> {
  return startRun(deps, input)
}

export { acceptProposal, answerRun, attachResult, interruptRun, leaveRun, rejectProposal }
