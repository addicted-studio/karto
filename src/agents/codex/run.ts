import { capabilitiesFromObservedEvents } from '../capabilities'
import { resolveCodexCommand } from './client'
import { CodexSession, type CodexWireMessage } from './session'
import { CODEX_METHODS } from './methods'
import { accountReadParams, initializeParams, initializedNotification } from './wire'
import { threadStartForRun, turnInterruptForRun, turnStartForRun } from './run-params'
import { eventKey } from '../scratch'
import { runState, type LiveRun } from '../run-state'
import type { RunDeps, RunStartResult } from '../run-types'
import { finishTask, markInProgress, openStore, patch, recordEvent, settle, storeProposals, workspaceOptions, type LaunchWork } from '../run-common'
import { rememberObservation } from '../../domain/workspace'
import type { ObservedCapabilities } from '../../shared/helpers'
import type { PendingQuestion, PendingRequest, PlanStep, RunStatus } from '../../shared/runs'
import { nowIso } from '../../shared/tasks'

interface CodexLive extends LiveRun {
  session: CodexSession
  threadId: string | null
  turnId: string | null
  notes: CodexWireMessage[]
  diffs: string[]
  exited: boolean
  startSettled: boolean
  resolveStart: (result: RunStartResult) => void
}

export function resolveRunLaunch(env: NodeJS.ProcessEnv = process.env): { command: string; args: string[] } | { message: string } {
  const override = env.FLOW_CODEX_COMMAND?.trim()
  if (override) {
    if (!env.FLOW_CODEX_ARGS?.trim()) return { command: override, args: ['app-server'] }
    try {
      const parsed = JSON.parse(env.FLOW_CODEX_ARGS) as unknown
      if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
        return { message: 'FLOW_CODEX_ARGS must be a JSON list of strings' }
      }
      return { command: override, args: parsed }
    } catch {
      return { message: 'FLOW_CODEX_ARGS is not valid JSON' }
    }
  }
  const resolved = resolveCodexCommand(env)
  if (!resolved) return { message: 'codex was not found on PATH and CODEX_BIN is unset' }
  return { command: resolved.command, args: ['app-server'] }
}

function codexLive(runId: string): CodexLive | null {
  const live = runState.live.get(runId)
  return live && live.adapter === 'codex' ? live as CodexLive : null
}

export function launchCodex(deps: RunDeps, work: LaunchWork): Promise<RunStartResult> {
  const launch = resolveRunLaunch(deps.env ?? process.env)
  if ('message' in launch) {
    settle(deps, work.vaultId, work.run.id, 'failed', 'cli_not_found', launch.message, work.now, false)
    work.onSettled()
    return Promise.resolve({ ok: false, code: 'cli_not_found', message: launch.message, runId: work.run.id })
  }
  const runId = work.run.id
  return new Promise((resolve) => {
    const session = new CodexSession({
      onNotification: (message) => onNote(deps, work.vaultId, runId, message, work.now),
      onServerRequest: (message) => onRequest(deps, work.vaultId, runId, message, work.now),
      onExit: () => {
        const current = codexLive(runId)
        if (current) current.exited = true
      },
    })
    const live: CodexLive = {
      runId,
      helperId: work.helper.id,
      adapter: 'codex',
      interruptRequested: false,
      session,
      threadId: null,
      turnId: null,
      notes: [],
      diffs: [],
      exited: false,
      startSettled: false,
      resolveStart: (result) => {
        if (!live.startSettled) {
          live.startSettled = true
          resolve(result)
        }
      },
      interrupt: () => interruptCodex(live),
      answer: (pending, decision, answers) => {
        if (pending.kind === 'unsupported') session.rejectRequest(pending.requestId, 'Karto did not grant this request')
        else if (pending.kind === 'question') session.respond(pending.requestId, questionBody(pending, answers))
        else session.respond(pending.requestId, { decision: decision === 'accept' ? 'accept' : 'decline' })
      },
      stop: () => session.stop(),
    }
    runState.live.set(runId, live)
    void drive(deps, work, live, launch).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'The run stopped unexpectedly'
      settle(deps, work.vaultId, runId, 'failed', 'protocol', message, work.now, false)
      live.resolveStart({ ok: false, code: 'protocol', message, runId })
    })
  })
}

async function interruptCodex(current: CodexLive): Promise<RunStartResult> {
  current.interruptRequested = true
  if (!current.threadId || !current.turnId) {
    current.session.stop()
    return { ok: true, code: 'ok', message: 'Stopped before the work started', runId: current.runId }
  }
  try {
    await current.session.request(CODEX_METHODS.turnInterrupt, turnInterruptForRun(current.threadId, current.turnId), 15_000)
  } catch (error) {
    current.session.stop()
    return { ok: false, code: 'interrupt_failed', message: error instanceof Error ? error.message : 'Karto could not stop the run', runId: current.runId }
  }
  return { ok: true, code: 'ok', message: null, runId: current.runId }
}

async function drive(deps: RunDeps, work: LaunchWork, current: CodexLive, launch: { command: string; args: string[] }): Promise<void> {
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    current.session.stop()
  }, work.timeoutMs)
  try {
    await current.session.start(launch.command, launch.args, work.scratch, { ...process.env, ...(deps.env ?? {}) })
    const handshake = Math.min(20_000, work.timeoutMs)
    const initialized = await current.session.request(CODEX_METHODS.initialize, initializeParams(), handshake)
    if (initialized.error) throw new Error(initialized.error.message ?? 'initialize failed')
    current.session.notify(initializedNotification().method, {})
    const accountMessage = await current.session.request(CODEX_METHODS.accountRead, accountReadParams(), handshake)
    if (accountMessage.error) throw new Error(accountMessage.error.message ?? 'account/read failed')
    const account = (accountMessage.result ?? {}) as { account?: unknown; requiresOpenaiAuth?: boolean }
    if (!account.account && account.requiresOpenaiAuth !== false) {
      const message = 'Codex is not signed in on this Mac. Nothing was started'
      settle(deps, work.vaultId, work.run.id, 'failed', 'not_logged_in', message, work.now, false)
      current.resolveStart({ ok: false, code: 'not_logged_in', message, runId: work.run.id })
      return
    }
    const threadMessage = await current.session.request(CODEX_METHODS.threadStart, threadStartForRun({ cwd: work.scratch, instructions: work.run.instructions, model: work.helper.model }), handshake)
    if (threadMessage.error) throw new Error(threadMessage.error.message ?? 'thread/start failed')
    const threadId = (threadMessage.result as { thread?: { id?: string } } | undefined)?.thread?.id
    if (!threadId) throw new Error('thread/start returned no thread id')
    current.threadId = threadId
    markInProgress(deps, work.run.taskId)
    patch(deps.supportDirectory, work.vaultId, work.run.id, { status: 'running', threadId, startedAt: nowIso(work.now()), updatedAt: nowIso(work.now()) })
    deps.onUpdate?.()
    current.resolveStart({ ok: true, code: 'ok', message: null, runId: work.run.id })
    const turnMessage = await current.session.request(CODEX_METHODS.turnStart, turnStartForRun(threadId, work.run.prompt, work.scratch), handshake)
    if (turnMessage.error) throw new Error(turnMessage.error.message ?? 'turn/start failed')
    const turnId = (turnMessage.result as { turn?: { id?: string } } | undefined)?.turn?.id ?? null
    if (turnId) {
      current.turnId = turnId
      patch(deps.supportDirectory, work.vaultId, work.run.id, { turnId, updatedAt: nowIso(work.now()) })
    }
    const completed = await waitForComplete(current, work.timeoutMs)
    const status = mapTerminal(completed, current)
    storeProposals(deps, work, current.diffs, 'Codex')
    const diverged = finishTask(deps, work.run, status)
    settle(deps, work.vaultId, work.run.id, status, codeFor(status, current), messageFor(status, current), work.now, diverged)
    remember(deps, work.helper.id, current.notes, status)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The run failed'
    // Karto's own time limit stops the process too; that is a timeout, not Codex quitting on its own.
    const code = timedOut ? 'timeout' : message.includes('exited') ? 'interrupted_by_exit' : message.includes('timeout') ? 'timeout' : 'protocol'
    const status: RunStatus = code === 'interrupted_by_exit' && current.interruptRequested ? 'interrupted' : 'failed'
    // An exit can be noticed before or after Codex answers turn/start; either way the user sees the same sentence.
    const shown = code === 'timeout'
      ? `Codex did not finish within ${Math.round(work.timeoutMs / 1000)} seconds, so Karto stopped it. The task was not marked done`
      : code === 'interrupted_by_exit' && status === 'failed' ? messageFor('failed', { ...current, exited: true }) ?? message : message
    if (current.threadId) storeProposals(deps, work, current.diffs, 'Codex')
    settle(deps, work.vaultId, work.run.id, status, code, shown, work.now, false)
    current.resolveStart({ ok: false, code, message: shown, runId: work.run.id })
  } finally {
    clearTimeout(timeout)
    current.session.stop()
    if (runState.live.get(work.run.id) === current) runState.live.delete(work.run.id)
    deps.onUpdate?.()
    work.onSettled()
  }
}

function onNote(deps: RunDeps, vaultId: string, runId: string, message: CodexWireMessage, now: () => Date): void {
  const current = codexLive(runId)
  if (!current) return
  current.notes.push(message)
  recordWire(deps, vaultId, runId, message, now)
  const turnId = readTurnId(message)
  if (turnId) current.turnId = turnId
  if (message.method === 'turn/diff/updated' || message.method === 'item/fileChange/patchUpdated') {
    const diff = diffText(message)
    if (diff) current.diffs.push(diff)
  }
  noteStructure(deps, vaultId, runId, message, now)
  deps.onUpdate?.()
}

function onRequest(deps: RunDeps, vaultId: string, runId: string, message: CodexWireMessage & { id: number; method: string }, now: () => Date): void {
  const current = codexLive(runId)
  if (!current) return
  current.notes.push(message)
  recordWire(deps, vaultId, runId, message, now)
  const store = openStore(deps.supportDirectory, vaultId)
  try {
    store.setPending(runId, pendingFrom(runId, message))
    store.updateRun(runId, { status: 'awaiting_input', updatedAt: nowIso(now()) })
  } finally {
    store.close()
  }
  deps.onUpdate?.()
}

function waitForComplete(current: CodexLive, timeoutMs: number): Promise<string | null> {
  const started = Date.now()
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      const note = current.notes.find((item) => item.method === 'turn/completed')
      if (note) {
        clearInterval(timer)
        resolve(readTurnStatus(note))
        return
      }
      if (current.exited || Date.now() - started > timeoutMs) {
        clearInterval(timer)
        resolve(null)
      }
    }, 20)
  })
}

function remember(deps: RunDeps, helperId: string, notes: CodexWireMessage[], status: RunStatus): void {
  const methods = notes.map((note) => note.method ?? '').filter((method) => method.length > 0)
  const observed = capabilitiesFromObservedEvents(methods, status === 'interrupted' ? 'interrupted' : status === 'succeeded' ? 'completed' : null)
  const next: ObservedCapabilities = {
    ...observed,
    approvals: observed.approvals || notes.some((note) => (note.method ?? '').includes('Approval') || note.method === 'item/tool/requestUserInput'),
    plan: observed.plan || notes.some((note) => note.method === 'turn/plan/updated'),
    subagentTree: notes.some((note) => {
      const item = itemOf(note)
      return item?.type === 'collabAgentToolCall' || item?.type === 'subAgentActivity'
    }),
    liveEvents: observed.liveEvents || notes.length > 0,
  }
  rememberObservation(workspaceOptions(deps), helperId, next)
}

function recordWire(deps: RunDeps, vaultId: string, runId: string, message: CodexWireMessage, now: () => Date): void {
  const method = message.method
  if (!method) return
  let text: string | undefined
  if (method === 'item/agentMessage/delta') {
    const delta = message.params && typeof message.params === 'object' ? (message.params as { delta?: string }).delta : ''
    if (typeof delta === 'string' && delta.length > 0) text = delta
  }
  recordEvent(deps, vaultId, runId, eventKey(method, message.params ?? null), method, message.params ?? null, now, text)
}

function noteStructure(deps: RunDeps, vaultId: string, runId: string, message: CodexWireMessage, now: () => Date): void {
  const store = openStore(deps.supportDirectory, vaultId)
  try {
    if (message.method === 'turn/plan/updated') {
      const plan = message.params && typeof message.params === 'object' ? (message.params as { plan?: Array<{ step?: string; status?: string }> }).plan : []
      const steps: PlanStep[] = []
      for (const step of plan ?? []) {
        if (typeof step.step !== 'string' || !isPlanStatus(step.status)) continue
        steps.push({ step: step.step, status: step.status })
      }
      store.updateRun(runId, { plan: steps, updatedAt: nowIso(now()) })
    }
    const item = itemOf(message)
    if (!item || (item.type !== 'collabAgentToolCall' && item.type !== 'subAgentActivity')) return
    const id = typeof item.id === 'string' ? item.id : typeof item.agentThreadId === 'string' ? item.agentThreadId : null
    if (!id) return
    store.upsertSubagent({
      id,
      runId,
      parentId: null,
      name: item.type === 'collabAgentToolCall' && typeof item.tool === 'string' ? item.tool : 'Nested agent',
      role: typeof item.prompt === 'string' ? item.prompt.slice(0, 180) : '',
      status: typeof item.status === 'string' ? item.status : typeof item.kind === 'string' ? item.kind : 'unknown',
      lastAction: typeof item.prompt === 'string' ? item.prompt.slice(0, 180) : typeof item.kind === 'string' ? item.kind : 'Working',
      updatedAt: nowIso(now()),
      result: null,
    })
  } finally {
    store.close()
  }
}

function pendingFrom(runId: string, message: CodexWireMessage & { id: number; method: string }): PendingRequest {
  const params = message.params && typeof message.params === 'object' ? message.params as Record<string, unknown> : {}
  if (message.method === 'item/tool/requestUserInput') {
    const questions = Array.isArray(params.questions) ? params.questions : []
    const parsed: PendingQuestion[] = questions.flatMap((question) => {
      if (!question || typeof question !== 'object') return []
      const record = question as { id?: string; question?: string; header?: string; options?: Array<{ label?: string }> | null }
      if (typeof record.id !== 'string') return []
      const options = Array.isArray(record.options) ? record.options.flatMap((option) => typeof option?.label === 'string' ? [option.label] : []) : []
      return [{ id: record.id, prompt: record.question || record.header || 'Question', options }]
    })
    return { runId, requestId: message.id, kind: 'question', title: 'A question', detail: parsed.map((question) => question.prompt).join('\n'), questions: parsed }
  }
  if (message.method.includes('Approval')) {
    const command = typeof params.command === 'string' ? params.command : Array.isArray(params.command) ? params.command.map(String).join(' ') : ''
    const reason = typeof params.reason === 'string' ? params.reason : ''
    return { runId, requestId: message.id, kind: 'approval', title: 'Asking to use a tool', detail: [reason, command].filter((line) => line.length > 0).join('\n') || 'Codex is waiting for a yes or a no', questions: [] }
  }
  return { runId, requestId: message.id, kind: 'unsupported', title: 'Asking for something Karto will not grant', detail: 'Karto did not approve this automatically', questions: [] }
}

function questionBody(pending: PendingRequest, answers: Record<string, string> | undefined): unknown {
  const body: Record<string, { answers: string[] }> = {}
  for (const question of pending.questions) {
    const text = answers?.[question.id]?.trim() || question.options[0] || ''
    body[question.id] = { answers: [text] }
  }
  return { answers: body }
}

function mapTerminal(status: string | null, current: CodexLive): RunStatus {
  if (status === 'completed') return 'succeeded'
  if (status === 'interrupted' || current.interruptRequested) return 'interrupted'
  if (status === 'failed') return 'failed'
  if (current.exited) return 'failed'
  return 'unknown'
}

function codeFor(status: RunStatus, current: CodexLive): string | null {
  if (status === 'succeeded') return null
  if (status === 'interrupted') return 'interrupted'
  if (status === 'unknown') return 'unknown'
  return current.exited ? 'interrupted_by_exit' : 'turn_failed'
}

function messageFor(status: RunStatus, current: CodexLive): string | null {
  if (status === 'succeeded') return null
  if (status === 'interrupted') return 'Stopped. The task was not marked done'
  if (status === 'unknown') return 'The run stopped sending events. Karto did not mark it done or idle'
  if (current.exited) return 'Codex stopped before it finished. The task was not marked done'
  return 'The run did not finish. The task was not marked done'
}

function readTurnId(message: CodexWireMessage): string | null {
  const params = message.params
  if (!params || typeof params !== 'object') return null
  const record = params as { turnId?: string; turn?: { id?: string } }
  return record.turn?.id ?? (typeof record.turnId === 'string' ? record.turnId : null)
}

function readTurnStatus(message: CodexWireMessage): string | null {
  const params = message.params
  if (!params || typeof params !== 'object') return null
  const turn = (params as { turn?: { status?: string } }).turn
  return typeof turn?.status === 'string' ? turn.status : null
}

function diffText(message: CodexWireMessage): string | null {
  const params = message.params
  if (!params || typeof params !== 'object') return null
  if (typeof (params as { diff?: string }).diff === 'string') return (params as { diff: string }).diff
  const changes = (params as { changes?: Array<{ diff?: string }> }).changes
  if (!Array.isArray(changes)) return null
  const text = changes.map((change) => change.diff ?? '').filter((diff) => diff.length > 0).join('\n')
  return text.length > 0 ? text : null
}

function itemOf(message: CodexWireMessage): Record<string, unknown> | null {
  const params = message.params
  if (!params || typeof params !== 'object') return null
  const item = (params as { item?: Record<string, unknown> }).item
  return item && typeof item === 'object' ? item : null
}

function isPlanStatus(value: string | undefined): value is PlanStep['status'] {
  return value === 'pending' || value === 'inProgress' || value === 'completed'
}
