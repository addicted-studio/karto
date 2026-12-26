import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { connectionOf } from './adapter'
import { launchClaude } from './claude/run'
import { launchCodex, resolveRunLaunch } from './codex/run'
import { launchGrok } from './grok/run'
import { prepareScratch } from './scratch'
import { runState } from './run-state'
import type { RunDeps, RunStartResult } from './run-types'
import { buildPrompt, finishTask, openStore, recordEvent, settle, workspaceOptions, type Launch, type LaunchWork } from './run-common'
import { ensureVault, readVaultId } from '../domain/flow-store'
import { loadWorkspace } from '../domain/workspace'
import type { WorkspaceSnapshot } from '../shared/workspace'
import { runsDatabasePath } from '../runs/database'
import type { HelperRecord } from '../shared/helpers'
import type { PendingRequest, RunRecord, RunStatus } from '../shared/runs'
import { APP_RUN_LIMIT } from '../shared/runs'
import { nowIso } from '../shared/tasks'

export { resolveRunLaunch }

const LAUNCHERS: Partial<Record<HelperRecord['connection'], Launch>> = {
  codex: launchCodex,
  claude: launchClaude,
  grok: launchGrok,
}

/** Statuses that hold a helper's slot. `unknown` holds it too: the work may still be going somewhere. */
const BUSY: readonly RunStatus[] = ['starting', 'running', 'awaiting_input', 'unknown']

export function recoverAbandonedRuns(vaultRoot: string, supportDirectory: string, now = new Date()): void {
  const vaultId = readVaultId(vaultRoot)
  if (!vaultId || runState.recovered.has(vaultId)) return
  runState.recovered.add(vaultId)
  const store = openStore(supportDirectory, vaultId)
  try {
    for (const run of store.openRuns()) {
      // A queued run was never sent, so it can wait for its turn again. Anything further along is not resent.
      // A delivered run lives in Grok, not in Karto; a restart changes nothing about it.
      if (runState.live.has(run.id) || run.status === 'unknown' || run.status === 'queued' || run.status === 'delivered') continue
      // A run that was waiting for the person loses its question with the process, so it says so: the person must not miss it.
      const asked = run.status === 'awaiting_input'
      store.updateRun(run.id, {
        status: 'unknown',
        updatedAt: nowIso(now),
        errorCode: asked ? 'stopped_waiting' : 'not_resumed',
        errorMessage: asked
          ? 'Karto closed while the agent waited for your answer. Start it again from the task'
          : 'Karto restarted while this was open. It was not sent again. The last event is kept',
      })
      store.setPending(run.id, null)
    }
  } finally {
    store.close()
  }
}

export function listRuns(vaultRoot: string, supportDirectory: string): RunRecord[] {
  const vaultId = readVaultId(vaultRoot)
  if (!vaultId) return []
  const store = openStore(supportDirectory, vaultId)
  try {
    return store.listRuns()
  } finally {
    store.close()
  }
}

/** The runs and the open question, read through one connection: the activity panel asks for both several times a second. */
export function runsAndPending(vaultRoot: string, supportDirectory: string): { runs: RunRecord[]; pending: PendingRequest | null } {
  const vaultId = readVaultId(vaultRoot)
  if (!vaultId) return { runs: [], pending: null }
  const store = openStore(supportDirectory, vaultId)
  try {
    let pending: PendingRequest | null = null
    for (const run of store.openRuns()) {
      pending = store.getPending(run.id)
      if (pending) break
    }
    return { runs: store.listRuns(), pending }
  } finally {
    store.close()
  }
}

export function readRunDetail(vaultRoot: string, supportDirectory: string, runId: string) {
  const vaultId = readVaultId(vaultRoot)
  if (!vaultId) return null
  const store = openStore(supportDirectory, vaultId)
  try {
    const run = store.getRun(runId)
    if (!run) return null
    return { run, events: store.listEvents(runId), proposals: store.listProposals(runId), subagents: store.listSubagents(runId), pending: store.getPending(runId) }
  } finally {
    store.close()
  }
}

export function pendingForVault(vaultRoot: string, supportDirectory: string): PendingRequest | null {
  const vaultId = readVaultId(vaultRoot)
  if (!vaultId) return null
  const store = openStore(supportDirectory, vaultId)
  try {
    for (const run of store.openRuns()) {
      const pending = store.getPending(run.id)
      if (pending) return pending
    }
    return null
  } finally {
    store.close()
  }
}

/**
 * Start pressed. The run is stored as queued first, then the scheduler starts it if the helper and the app
 * have a free slot. When it starts now, this waits for the adapter's start result as before; otherwise the
 * run waits in the queue and starts when a slot frees up.
 */
export async function startRun(deps: RunDeps, input: { taskId: string; helperId: string; contextPaths: string[] }): Promise<RunStartResult> {
  const queued = enqueueRun(deps, input)
  if (!queued.ok) return queued
  const started = await pumpQueue(deps)
  const launched = started.get(queued.runId!)
  if (launched) return launched
  return { ok: true, code: 'queued', message: queuedMessage(deps, input.helperId), runId: queued.runId }
}

export function enqueueRun(deps: RunDeps, input: { taskId: string; helperId: string; contextPaths: string[] }, now = (deps.now ?? (() => new Date()))()): RunStartResult {
  const refuse = (code: string, message: string): RunStartResult => ({ ok: false, code, message, runId: null })
  const vault = ensureVault(deps.vaultRoot, deps.supportDirectory)
  if (!vault.ok) return refuse('flow_setup', vault.message)
  recoverAbandonedRuns(deps.vaultRoot, deps.supportDirectory, now)
  const workspace = loadWorkspace(workspaceOptions(deps))
  if (workspace.flowError) return refuse('flow_unreadable', workspace.flowError)
  const task = workspace.tasks.find((item) => item.id === input.taskId)
  const helper = workspace.helpers.find((item) => item.id === input.helperId)
  if (!task) return refuse('missing_task', 'That task is not in this folder')
  if (!helper) return refuse('missing_helper', 'Choose an agent that is saved in this folder')
  const ready = readiness(deps, helper)
  if (ready) return refuse(ready.code, ready.message)
  const store = openStore(deps.supportDirectory, vault.vaultId)
  try {
    const open = store.openRuns().find((run) => run.taskId === task.id)
    if (open) {
      const message = open.status === 'queued'
        ? 'This task is already waiting in the queue. Karto did not add it twice'
        : 'This task already has a run open. Karto did not start a second one'
      return { ok: false, code: 'busy', message, runId: open.id }
    }
    const paths = [...new Set(input.contextPaths.map((path) => path.trim()).filter((path) => path.length > 0))]
    const stamp = nowIso(now)
    const run: RunRecord = {
      id: randomUUID(),
      vaultId: vault.vaultId,
      taskId: task.id,
      helperId: helper.id,
      adapter: helper.connection,
      status: 'queued',
      threadId: null,
      turnId: null,
      createdAt: stamp,
      updatedAt: stamp,
      startedAt: null,
      finishedAt: null,
      instructions: helper.instructions,
      contextPaths: paths,
      prompt: buildPrompt(helper.name, helper.role, helper.instructions, task.title, task.body, paths),
      summary: '',
      errorCode: null,
      errorMessage: null,
      taskRevision: task.revision,
      taskTitle: task.title,
      taskBody: task.body,
      diverged: false,
      plan: [],
      scratchPath: null,
    }
    store.insertRun(run)
    deps.onUpdate?.()
    return { ok: true, code: 'queued', message: null, runId: run.id }
  } finally {
    store.close()
  }
}

/**
 * One scheduler pass: start queued runs, oldest first, while their helper and the app have free slots.
 * Passes run one after another. The returned map holds the start results of the runs this pass started.
 */
export function pumpQueue(deps: RunDeps): Promise<Map<string, Promise<RunStartResult>>> {
  const pass = runState.pumping.then(() => pumpOnce(deps), () => pumpOnce(deps))
  runState.pumping = pass.catch(() => undefined)
  return pass
}

function pumpOnce(deps: RunDeps): Map<string, Promise<RunStartResult>> {
  const started = new Map<string, Promise<RunStartResult>>()
  const vaultId = readVaultId(deps.vaultRoot)
  if (!vaultId) return started
  const workspace = loadWorkspace(workspaceOptions(deps))
  if (workspace.flowError) return started
  const now = deps.now ?? (() => new Date())
  pickUpAssigned(deps, workspace, vaultId, now)
  const store = openStore(deps.supportDirectory, vaultId)
  let open: RunRecord[]
  try {
    open = store.openRuns()
  } finally {
    store.close()
  }
  const appLimit = Math.max(1, deps.appRunLimit ?? APP_RUN_LIMIT)
  const busyByHelper = new Map<string, number>()
  let busyTotal = 0
  for (const run of open) {
    if (!BUSY.includes(run.status)) continue
    busyTotal += 1
    busyByHelper.set(run.helperId, (busyByHelper.get(run.helperId) ?? 0) + 1)
  }
  const queue = open.filter((run) => run.status === 'queued').sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  for (const run of queue) {
    if (busyTotal >= appLimit) break
    const helper = workspace.helpers.find((item) => item.id === run.helperId)
    if (!helper) {
      settle(deps, vaultId, run.id, 'cancelled', 'missing_helper', 'The agent was removed before this started. It was never sent', now, false)
      continue
    }
    if ((busyByHelper.get(helper.id) ?? 0) >= helper.parallelLimit) continue
    busyTotal += 1
    busyByHelper.set(helper.id, (busyByHelper.get(helper.id) ?? 0) + 1)
    started.set(run.id, launch(deps, vaultId, workspace, run, helper, now))
  }
  if (started.size > 0) deps.onUpdate?.()
  return started
}

/**
 * Auto pickup, for helpers where the user turned it on: a Backlog task assigned to the helper joins the
 * queue as if Start had been pressed, with no attached files. A task that has had any run before is left
 * alone, so a failed or stopped run is never retried on its own.
 */
function pickUpAssigned(deps: RunDeps, workspace: WorkspaceSnapshot, vaultId: string, now: () => Date): void {
  const helpers = workspace.helpers.filter((helper) => helper.autoPickup && readiness(deps, helper) === null)
  if (helpers.length === 0) return
  const store = openStore(deps.supportDirectory, vaultId)
  let tried: Set<string>
  try {
    tried = new Set(store.listRuns().map((run) => run.taskId))
  } finally {
    store.close()
  }
  for (const helper of helpers) {
    for (const task of workspace.tasks) {
      if (task.assigneeId !== helper.id || task.status !== 'backlog' || tried.has(task.id)) continue
      tried.add(task.id)
      enqueueRun(deps, { taskId: task.id, helperId: helper.id, contextPaths: [] }, now())
    }
  }
}

/** Takes a queued run to `starting` and hands it to its adapter. Everything before the adapter is synchronous. */
function launch(deps: RunDeps, vaultId: string, workspace: WorkspaceSnapshot, run: RunRecord, helper: HelperRecord, now: () => Date): Promise<RunStartResult> {
  const fail = (code: string, message: string): Promise<RunStartResult> => {
    settle(deps, vaultId, run.id, 'failed', code, message, now, false)
    void pumpQueue(deps)
    return Promise.resolve({ ok: false, code, message, runId: run.id })
  }
  const task = workspace.tasks.find((item) => item.id === run.taskId)
  if (!task) return fail('missing_task', 'The task was removed before this started. It was never sent')
  const ready = readiness(deps, helper)
  if (ready) return fail(ready.code, ready.message)
  const launcher = LAUNCHERS[helper.connection]
  if (!launcher) return fail('adapter_unavailable', connectionOf(helper.connection).unavailableReason ?? 'This connection cannot start runs yet')
  const scratch = join(deps.supportDirectory, 'vaults', vaultId, 'scratch', run.id)
  mkdirSync(scratch, { recursive: true })
  const prepared = prepareScratch({
    vaultRoot: deps.vaultRoot,
    scratchRoot: scratch,
    paths: run.contextPaths,
    taskTitle: task.title,
    taskBody: task.body,
    instructions: helper.instructions,
  })
  if (!prepared.ok) return fail('context', prepared.message)
  // The run records what was sent, so the task and helper are read again now, not when Start was pressed.
  const fresh: RunRecord = {
    ...run,
    status: 'starting',
    adapter: helper.connection,
    instructions: helper.instructions,
    prompt: buildPrompt(helper.name, helper.role, helper.instructions, task.title, task.body, run.contextPaths),
    taskRevision: task.revision,
    taskTitle: task.title,
    taskBody: task.body,
    scratchPath: scratch,
    updatedAt: nowIso(now()),
  }
  const store = openStore(deps.supportDirectory, vaultId)
  try {
    store.updateRun(run.id, fresh)
  } finally {
    store.close()
  }
  const work: LaunchWork = {
    vaultId,
    run: fresh,
    helper,
    scratch,
    files: prepared.files,
    timeoutMs: deps.timeoutMs ?? 30 * 60 * 1000,
    now,
    onSettled: () => {
      void pumpQueue(deps)
    },
  }
  return launcher(deps, work)
}

/** Whether a helper's connection can start a run on this Mac right now. Null means it can. */
function readiness(deps: RunDeps, helper: HelperRecord): { code: string; message: string } | null {
  const connection = connectionOf(helper.connection)
  if (!connection.startable) return { code: 'adapter_unavailable', message: connection.unavailableReason ?? 'This connection cannot start runs yet' }
  if (helper.connection === 'claude' && !deps.claudeApiKey?.()) {
    return { code: 'no_api_key', message: 'Add your Anthropic API key in the agent settings first. Karto does not use a Claude.ai sign-in' }
  }
  if (helper.connection === 'grok') {
    if (!helper.grok) return { code: 'no_bot', message: 'Name the Grok Bot this agent sends to in the agent settings' }
    if (!deps.grokWebhook?.(helper.id)) return { code: 'no_webhook', message: `Add the routine webhook for ${helper.grok.botName} on the agent screen first` }
  }
  return null
}

function queuedMessage(deps: RunDeps, helperId: string): string {
  const helper = loadWorkspace(workspaceOptions(deps)).helpers.find((item) => item.id === helperId)
  const name = helper?.name.trim() ? helper.name : 'This agent'
  return `${name} is busy. This task waits in the queue and starts on its own when a slot frees up`
}

export async function answerRun(deps: RunDeps, input: { runId: string; requestId: number; decision: 'accept' | 'decline'; answers?: Record<string, string> }): Promise<RunStartResult> {
  const current = runState.live.get(input.runId)
  if (!current) return { ok: false, code: 'not_attached', message: 'That question is no longer waiting', runId: input.runId }
  const vaultId = readVaultId(deps.vaultRoot)
  if (!vaultId) return { ok: false, code: 'flow_setup', message: 'This folder is not set up for agents', runId: input.runId }
  const store = openStore(deps.supportDirectory, vaultId)
  let pending: PendingRequest | null = null
  try {
    pending = store.getPending(input.runId)
  } finally {
    store.close()
  }
  if (!pending || pending.requestId !== input.requestId) return { ok: false, code: 'not_waiting', message: 'That question is no longer waiting', runId: input.runId }
  try {
    current.answer(pending, input.decision, input.answers)
  } catch (error) {
    return { ok: false, code: 'protocol', message: error instanceof Error ? error.message : 'The answer could not be sent', runId: input.runId }
  }
  const writing = openStore(deps.supportDirectory, vaultId)
  try {
    writing.setPending(input.runId, null)
    writing.updateRun(input.runId, { status: 'running', updatedAt: nowIso((deps.now ?? (() => new Date()))()) })
  } finally {
    writing.close()
  }
  deps.onUpdate?.()
  return { ok: true, code: 'ok', message: null, runId: input.runId }
}

/** Stop pressed. A queued run is taken out of the queue; a live run is asked to stop. Other runs keep going. */
export async function interruptRun(deps: RunDeps, runId: string): Promise<RunStartResult> {
  const vaultId = readVaultId(deps.vaultRoot)
  if (!vaultId) return { ok: false, code: 'flow_setup', message: 'This folder is not set up for agents', runId }
  const current = runState.live.get(runId)
  if (current) return current.interrupt()
  const store = openStore(deps.supportDirectory, vaultId)
  let run: RunRecord | null
  try {
    run = store.getRun(runId)
  } finally {
    store.close()
  }
  if (run?.status === 'queued') {
    settle(deps, vaultId, runId, 'cancelled', 'cancelled', 'Taken out of the queue. It was never sent', deps.now ?? (() => new Date()), false)
    deps.onUpdate?.()
    return { ok: true, code: 'ok', message: null, runId }
  }
  return { ok: false, code: 'not_attached', message: 'Karto is not watching a live run for that task', runId }
}

export function leaveRun(deps: RunDeps, runId: string): RunStartResult {
  const vaultId = readVaultId(deps.vaultRoot)
  if (!vaultId) return { ok: false, code: 'flow_setup', message: 'This folder is not set up for agents', runId }
  const store = openStore(deps.supportDirectory, vaultId)
  try {
    const run = store.getRun(runId)
    if (!run) return { ok: false, code: 'missing_run', message: 'That run is not in the history', runId }
    if (run.status !== 'unknown' && run.status !== 'delivered') return { ok: false, code: 'still_known', message: 'This run is still known. Use Stop if it is working', runId }
    if (runState.live.has(runId)) return { ok: false, code: 'still_attached', message: 'Karto is still watching this run', runId }
    const stamp = nowIso((deps.now ?? (() => new Date()))())
    if (run.status === 'delivered') {
      // The bot may still finish in Grok; Karto only stops waiting for it here.
      store.updateRun(runId, { status: 'cancelled', updatedAt: stamp, finishedAt: stamp, errorCode: 'closed', errorMessage: 'Closed without a result. Karto did not send it again' })
      store.appendEvent(runId, `closed:${runId}`, stamp, 'grok/closed', {})
    } else {
      store.updateRun(runId, { status: 'interrupted', updatedAt: stamp, finishedAt: stamp, errorCode: 'not_resumed', errorMessage: 'Left as unfinished. Karto did not start it again' })
    }
    store.setPending(runId, null)
  } finally {
    store.close()
  }
  deps.onUpdate?.()
  // The helper's slot is free again, so the next queued run may start.
  void pumpQueue(deps)
  return { ok: true, code: 'ok', message: null, runId }
}

/**
 * The user copied the result from a Grok Bot chat. The run counts as succeeded with that text as its
 * result, and the task moves to Review like any other finished run.
 */
export function attachResult(deps: RunDeps, runId: string, text: unknown): RunStartResult {
  const vaultId = readVaultId(deps.vaultRoot)
  if (!vaultId) return { ok: false, code: 'flow_setup', message: 'This folder is not set up for agents', runId }
  const result = typeof text === 'string' ? text.trim() : ''
  if (result.length === 0) return { ok: false, code: 'empty', message: 'Paste the result from the bot’s chat first', runId }
  if (result.length > 100_000) return { ok: false, code: 'too_long', message: 'That result is too long to keep with the run', runId }
  const now = deps.now ?? (() => new Date())
  const store = openStore(deps.supportDirectory, vaultId)
  let run: RunRecord | null
  try {
    run = store.getRun(runId)
  } finally {
    store.close()
  }
  if (!run) return { ok: false, code: 'missing_run', message: 'That run is not in the history', runId }
  if (run.adapter !== 'grok' || (run.status !== 'delivered' && run.status !== 'unknown')) {
    return { ok: false, code: 'not_waiting', message: 'Only a run sent to a Grok Bot takes a result by hand', runId }
  }
  const stampNow = nowIso(now())
  const writing = openStore(deps.supportDirectory, vaultId)
  try {
    writing.updateRun(runId, { summary: result, updatedAt: stampNow })
  } finally {
    writing.close()
  }
  recordEvent(deps, vaultId, runId, `result:${runId}`, 'grok/result', { length: result.length }, now)
  const diverged = finishTask(deps, run, 'succeeded')
  settle(deps, vaultId, runId, 'succeeded', null, null, now, diverged)
  deps.onUpdate?.()
  void pumpQueue(deps)
  return { ok: true, code: 'ok', message: null, runId }
}

export { runsDatabasePath }
