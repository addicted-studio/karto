import { join, relative, resolve, isAbsolute } from 'node:path'
import type { CanUseTool, Options, PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { runState, type LiveRun } from '../run-state'
import type { RunDeps, RunStartResult } from '../run-types'
import { finishTask, markInProgress, openStore, patch, recordEvent, settle, storeProposals, workspaceOptions, type LaunchWork } from '../run-common'
import { rememberObservation } from '../../domain/workspace'
import type { ObservedCapabilities } from '../../shared/helpers'
import type { PendingQuestion, PendingRequest, PlanStep, RunStatus } from '../../shared/runs'
import { nowIso } from '../../shared/tasks'
import { FLOW_VERSION } from '../../shared/version'
import { claudeExecutablePath } from './executable'
import type { ClaudeQuery } from './types'

/** Tools that only touch files. Inside the run folder they need no question; anywhere else they are refused. */
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'LS'])
/** Tools that would reach the user's Mac or accounts beyond this run. Karto does not offer them at all. */
const DISALLOWED = ['CronCreate', 'CronDelete', 'RemoteTrigger', 'PushNotification', 'EnterWorktree', 'ExitWorktree', 'SendUserMessage', 'SendUserFile', 'Artifact']
/** Variables that would let the CLI sign in some other way than the API key Karto passes. */
const OTHER_AUTH = ['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_PROFILE']

interface Waiting {
  pending: PendingRequest
  settle: (result: PermissionResult) => void
  input: Record<string, unknown>
}

interface ClaudeLive extends LiveRun {
  abort: AbortController
  sessionId: string | null
  started: boolean
  startSettled: boolean
  resolveStart: (result: RunStartResult) => void
  waiting: Map<number, Waiting>
  nextRequestId: number
  seen: Set<string>
  /** Tool use ids of nested agents, so their results can be matched to the right node. */
  subagents: Set<string>
  /** What this run actually did, for the helper's observed capabilities. */
  methods: string[]
}

/** Builds the CLI's environment: the user's PATH and locale, the API key, and nothing that signs in another way. */
export function claudeEnvironment(base: NodeJS.ProcessEnv, apiKey: string, configDirectory: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base }
  for (const name of OTHER_AUTH) delete env[name]
  env.ANTHROPIC_API_KEY = apiKey
  // Karto's own config folder: the CLI never reads ~/.claude, so a Claude.ai login there is not used.
  env.CLAUDE_CONFIG_DIR = configDirectory
  env.CLAUDE_AGENT_SDK_CLIENT_APP = `flow/${FLOW_VERSION}`
  return env
}

export function launchClaude(deps: RunDeps, work: LaunchWork): Promise<RunStartResult> {
  const runId = work.run.id
  const apiKey = deps.claudeApiKey?.() ?? null
  if (!apiKey) {
    const message = 'Add your Anthropic API key in the agent settings first. Nothing was sent'
    settle(deps, work.vaultId, runId, 'failed', 'no_api_key', message, work.now, false)
    work.onSettled()
    return Promise.resolve({ ok: false, code: 'no_api_key', message, runId })
  }
  return new Promise((resolveLaunch) => {
    const abort = new AbortController()
    const live: ClaudeLive = {
      runId,
      helperId: work.helper.id,
      adapter: 'claude',
      interruptRequested: false,
      abort,
      sessionId: null,
      started: false,
      startSettled: false,
      resolveStart: (result) => {
        if (!live.startSettled) {
          live.startSettled = true
          resolveLaunch(result)
        }
      },
      waiting: new Map(),
      nextRequestId: 1,
      seen: new Set(),
      subagents: new Set(),
      methods: [],
      interrupt: async () => {
        live.interruptRequested = true
        abort.abort()
        return { ok: true, code: 'ok', message: live.started ? null : 'Stopped before the work started', runId }
      },
      answer: (pending, decision, answers) => {
        const waiting = live.waiting.get(pending.requestId)
        if (!waiting) throw new Error('That request is no longer waiting')
        live.waiting.delete(pending.requestId)
        waiting.settle(decide(waiting, decision, answers))
      },
      stop: () => abort.abort(),
    }
    runState.live.set(runId, live)
    void drive(deps, work, live, apiKey).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'The run stopped unexpectedly'
      settle(deps, work.vaultId, runId, 'failed', 'protocol', message, work.now, false)
      live.resolveStart({ ok: false, code: 'protocol', message, runId })
    })
  })
}

async function drive(deps: RunDeps, work: LaunchWork, live: ClaudeLive, apiKey: string): Promise<void> {
  const timeout = setTimeout(() => live.abort.abort(), work.timeoutMs)
  const methods = live.methods
  let status: RunStatus = 'unknown'
  let code: string | null = 'unknown'
  let message: string | null = 'The run ended without a result. Karto did not mark it done'
  let assistantError: string | null = null
  try {
    const query = deps.claudeQuery ?? await loadQuery()
    const options: Options = {
      cwd: work.scratch,
      env: claudeEnvironment({ ...process.env, ...(deps.env ?? {}) }, apiKey, join(deps.supportDirectory, 'claude')),
      abortController: live.abort,
      model: work.helper.model ?? undefined,
      permissionMode: 'default',
      canUseTool: permissionGate(deps, work, live),
      disallowedTools: DISALLOWED,
      // No user or project settings, CLAUDE.md, hooks, or plugins: the helper's own instructions are the only ones.
      settingSources: [],
      systemPrompt: { type: 'preset', preset: 'claude_code', append: work.run.instructions.trim() || undefined },
      persistSession: false,
      pathToClaudeCodeExecutable: claudeExecutablePath(),
    }
    const stream = query({ prompt: work.run.prompt, options }) as AsyncIterable<unknown>
    for await (const raw of stream) {
      const event = raw as SdkEvent
      if (event.type === 'system' && event.subtype === 'init') {
        methods.push('system/init')
        if (event.apiKeySource !== 'ANTHROPIC_API_KEY') {
          // Anthropic does not allow a third-party app to use a Claude.ai login. Stop before any work is sent.
          live.abort.abort()
          status = 'failed'
          code = 'auth_source'
          message = 'Claude did not use the API key Karto passed, so Karto stopped it before any work. Karto never uses a Claude.ai sign-in'
          live.resolveStart({ ok: false, code, message, runId: work.run.id })
          break
        }
        live.started = true
        live.sessionId = typeof event.session_id === 'string' ? event.session_id : null
        markInProgress(deps, work.run.taskId)
        patch(deps.supportDirectory, work.vaultId, work.run.id, { status: 'running', threadId: live.sessionId, startedAt: nowIso(work.now()), updatedAt: nowIso(work.now()) })
        recordEvent(deps, work.vaultId, work.run.id, `init:${live.sessionId ?? ''}`, 'claude/init', { model: event.model ?? null }, work.now)
        deps.onUpdate?.()
        live.resolveStart({ ok: true, code: 'ok', message: null, runId: work.run.id })
        continue
      }
      if (event.type === 'assistant') {
        if (typeof event.error === 'string') assistantError = event.error
        noteAssistant(deps, work, live, event, methods)
        deps.onUpdate?.()
        continue
      }
      if (event.type === 'user') {
        noteToolResults(deps, work, live, event)
        continue
      }
      if (event.type === 'result') {
        methods.push('result')
        recordEvent(deps, work.vaultId, work.run.id, `result:${event.uuid ?? event.session_id ?? ''}`, 'claude/result', { subtype: event.subtype ?? null, isError: event.is_error === true }, work.now)
        if (event.subtype === 'success' && event.is_error !== true) {
          status = 'succeeded'
          code = null
          message = null
        } else {
          status = 'failed'
          code = assistantError === 'authentication_failed' ? 'auth_failed' : event.subtype ?? 'failed'
          message = failureMessage(assistantError, event.subtype ?? null)
        }
      }
    }
  } catch (error) {
    if (live.interruptRequested) {
      status = 'interrupted'
      code = 'interrupted'
      message = 'Stopped. The task was not marked done'
    } else if (code !== 'auth_source') {
      status = 'failed'
      code = live.started ? 'protocol' : 'start_failed'
      message = error instanceof Error ? error.message : 'Claude stopped before it finished. The task was not marked done'
    }
  } finally {
    clearTimeout(timeout)
    for (const waiting of live.waiting.values()) waiting.settle({ behavior: 'deny', message: 'The run ended' })
    live.waiting.clear()
  }
  try {
    if (live.interruptRequested && status !== 'succeeded') {
      status = 'interrupted'
      code = 'interrupted'
      message = 'Stopped. The task was not marked done'
    }
    if (!live.started) {
      live.resolveStart({ ok: false, code: code ?? 'start_failed', message, runId: work.run.id })
    } else {
      storeProposals(deps, work, [], 'Claude')
    }
    const diverged = finishTask(deps, work.run, status)
    settle(deps, work.vaultId, work.run.id, status, code, message, work.now, diverged)
    if (live.started) remember(deps, work.helper.id, methods, status)
  } finally {
    live.abort.abort()
    if (runState.live.get(work.run.id) === live) runState.live.delete(work.run.id)
    deps.onUpdate?.()
    work.onSettled()
  }
}

async function loadQuery(): Promise<ClaudeQuery> {
  // The SDK is an ES module; the main process bundle is CommonJS, so it is loaded on first use.
  const sdk = await import('@anthropic-ai/claude-agent-sdk')
  return sdk.query as ClaudeQuery
}

function permissionGate(deps: RunDeps, work: LaunchWork, live: ClaudeLive): CanUseTool {
  return async (toolName, input, context) => {
    if (context.blockedPath && !inside(work.scratch, context.blockedPath)) {
      return { behavior: 'deny', message: 'Karto keeps this agent inside its run folder' }
    }
    if (FILE_TOOLS.has(toolName)) {
      const target = filePathOf(input)
      if (target === null || inside(work.scratch, target)) return { behavior: 'allow', updatedInput: input }
      return { behavior: 'deny', message: 'Karto keeps this agent inside its run folder' }
    }
    if (toolName === 'TodoWrite') return { behavior: 'allow', updatedInput: input }
    const requestId = live.nextRequestId++
    live.methods.push('approval')
    const pending = toolName === 'AskUserQuestion'
      ? questionPending(work.run.id, requestId, input)
      : approvalPending(work.run.id, requestId, toolName, input)
    return new Promise<PermissionResult>((settleRequest) => {
      const done = (result: PermissionResult): void => {
        context.signal.removeEventListener('abort', onAbort)
        settleRequest(result)
      }
      const onAbort = (): void => {
        live.waiting.delete(requestId)
        done({ behavior: 'deny', message: 'The run was stopped' })
      }
      context.signal.addEventListener('abort', onAbort)
      live.waiting.set(requestId, { pending, input, settle: done })
      const store = openStore(deps.supportDirectory, work.vaultId)
      try {
        store.setPending(work.run.id, pending)
        store.updateRun(work.run.id, { status: 'awaiting_input', updatedAt: nowIso(work.now()) })
      } finally {
        store.close()
      }
      recordEvent(deps, work.vaultId, work.run.id, `ask:${requestId}`, toolName === 'AskUserQuestion' ? 'claude/question' : 'claude/approval', { tool: toolName }, work.now)
      deps.onUpdate?.()
    })
  }
}

function decide(waiting: Waiting, decision: 'accept' | 'decline', answers: Record<string, string> | undefined): PermissionResult {
  if (waiting.pending.kind === 'question') {
    const replies: Record<string, string> = {}
    for (const question of waiting.pending.questions) {
      replies[question.prompt] = answers?.[question.id]?.trim() || question.options[0] || ''
    }
    return { behavior: 'allow', updatedInput: { ...waiting.input, answers: replies } }
  }
  if (decision === 'accept') return { behavior: 'allow', updatedInput: waiting.input }
  return { behavior: 'deny', message: 'The user said no to this' }
}

function questionPending(runId: string, requestId: number, input: Record<string, unknown>): PendingRequest {
  const questions = Array.isArray(input.questions) ? input.questions : []
  const parsed: PendingQuestion[] = questions.flatMap((question, index) => {
    if (!question || typeof question !== 'object') return []
    const record = question as { question?: unknown; options?: unknown }
    if (typeof record.question !== 'string') return []
    const options = Array.isArray(record.options)
      ? record.options.flatMap((option) => option && typeof option === 'object' && typeof (option as { label?: unknown }).label === 'string' ? [(option as { label: string }).label] : [])
      : []
    return [{ id: `q${index + 1}`, prompt: record.question, options }]
  })
  return { runId, requestId, kind: 'question', title: 'A question', detail: parsed.map((question) => question.prompt).join('\n'), questions: parsed }
}

function approvalPending(runId: string, requestId: number, toolName: string, input: Record<string, unknown>): PendingRequest {
  const command = typeof input.command === 'string' ? input.command : null
  const url = typeof input.url === 'string' ? input.url : null
  const description = typeof input.description === 'string' ? input.description : null
  const detail = [`${toolName}`, description, command ?? url].filter((line): line is string => typeof line === 'string' && line.length > 0).join('\n')
  return { runId, requestId, kind: 'approval', title: 'Asking to use a tool', detail: detail.slice(0, 2000), questions: [] }
}

function noteAssistant(deps: RunDeps, work: LaunchWork, live: ClaudeLive, event: SdkEvent, methods: string[]): void {
  const blocks = Array.isArray(event.message?.content) ? event.message.content : []
  const base = event.uuid ?? event.message?.id ?? `${Date.now()}`
  blocks.forEach((block, index) => {
    const key = `${base}:${index}`
    if (live.seen.has(key)) return
    live.seen.add(key)
    if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      // Text from a nested agent is its own; only the main agent's text is the run's public reply.
      const text = event.parent_tool_use_id ? undefined : `${block.text}\n`
      recordEvent(deps, work.vaultId, work.run.id, key, 'claude/text', { nested: Boolean(event.parent_tool_use_id) }, work.now, text)
      return
    }
    if (block.type !== 'tool_use' || typeof block.name !== 'string') return
    methods.push(`tool/${block.name}`)
    recordEvent(deps, work.vaultId, work.run.id, key, 'claude/tool', { name: block.name }, work.now)
    if (block.name === 'TodoWrite') {
      const plan = planFrom(block.input)
      if (plan) patch(deps.supportDirectory, work.vaultId, work.run.id, { plan, updatedAt: nowIso(work.now()) })
      return
    }
    if ((block.name === 'Agent' || block.name === 'Task') && typeof block.id === 'string') {
      live.subagents.add(block.id)
      const input = (block.input ?? {}) as { subagent_type?: unknown; description?: unknown; prompt?: unknown }
      const store = openStore(deps.supportDirectory, work.vaultId)
      try {
        store.upsertSubagent({
          id: block.id,
          runId: work.run.id,
          parentId: event.parent_tool_use_id ?? null,
          name: typeof input.subagent_type === 'string' && input.subagent_type.length > 0 ? input.subagent_type : 'Nested agent',
          role: typeof input.description === 'string' ? input.description.slice(0, 180) : '',
          status: 'running',
          lastAction: typeof input.description === 'string' ? input.description.slice(0, 180) : 'Working',
          updatedAt: nowIso(work.now()),
          result: null,
        })
      } finally {
        store.close()
      }
    }
  })
}

function noteToolResults(deps: RunDeps, work: LaunchWork, live: ClaudeLive, event: SdkEvent): void {
  const content = event.message?.content
  if (!Array.isArray(content)) return
  for (const block of content) {
    if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string' || !live.subagents.has(block.tool_use_id)) continue
    const store = openStore(deps.supportDirectory, work.vaultId)
    try {
      const existing = store.listSubagents(work.run.id).find((item) => item.id === block.tool_use_id)
      if (!existing) continue
      store.upsertSubagent({
        ...existing,
        status: block.is_error === true ? 'failed' : 'completed',
        lastAction: block.is_error === true ? 'Could not finish' : 'Finished',
        updatedAt: nowIso(work.now()),
        result: resultText(block.content),
      })
    } finally {
      store.close()
    }
  }
  deps.onUpdate?.()
}

function remember(deps: RunDeps, helperId: string, methods: string[], status: RunStatus): void {
  const observed: ObservedCapabilities = {
    start: status === 'succeeded' || status === 'interrupted',
    resume: false,
    interrupt: status === 'interrupted',
    approvals: methods.includes('approval'),
    liveEvents: methods.length > 0,
    subagentTree: methods.some((method) => method === 'tool/Agent' || method === 'tool/Task'),
    plan: methods.includes('tool/TodoWrite'),
    resultDelivery: status === 'succeeded',
  }
  rememberObservation(workspaceOptions(deps), helperId, observed)
}

function planFrom(input: unknown): PlanStep[] | null {
  if (!input || typeof input !== 'object') return null
  const todos = (input as { todos?: unknown }).todos
  if (!Array.isArray(todos)) return null
  const steps: PlanStep[] = []
  for (const todo of todos) {
    if (!todo || typeof todo !== 'object') continue
    const record = todo as { content?: unknown; status?: unknown }
    if (typeof record.content !== 'string') continue
    const status = record.status === 'completed' ? 'completed' : record.status === 'in_progress' ? 'inProgress' : record.status === 'pending' ? 'pending' : null
    if (status) steps.push({ step: record.content, status })
  }
  return steps
}

function failureMessage(assistantError: string | null, subtype: string | null): string {
  if (assistantError === 'authentication_failed') return 'Anthropic did not accept the API key. Check it in the agent settings. The task was not marked done'
  if (assistantError === 'billing_error') return 'Anthropic refused the request for billing reasons. The task was not marked done'
  if (assistantError === 'rate_limit') return 'Anthropic rate-limited the request. The task was not marked done'
  if (subtype === 'error_max_turns') return 'Claude reached its turn limit before finishing. The task was not marked done'
  return 'Claude did not finish. The task was not marked done'
}

function resultText(content: unknown): string | null {
  if (typeof content === 'string') return content.slice(0, 2000)
  if (!Array.isArray(content)) return null
  const text = content.flatMap((part) => part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? [(part as { text: string }).text] : []).join('\n')
  return text.length > 0 ? text.slice(0, 2000) : null
}

function filePathOf(input: Record<string, unknown>): string | null {
  for (const key of ['file_path', 'notebook_path', 'path']) {
    if (typeof input[key] === 'string' && (input[key] as string).length > 0) return input[key] as string
  }
  return null
}

function inside(root: string, target: string): boolean {
  const absolute = isAbsolute(target) ? resolve(target) : resolve(root, target)
  const rel = relative(resolve(root), absolute)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** The fields of SDK messages this adapter reads. Everything else is ignored. */
interface SdkEvent {
  type: string
  subtype?: string
  uuid?: string
  session_id?: string
  apiKeySource?: string
  model?: string
  error?: string
  is_error?: boolean
  parent_tool_use_id?: string | null
  message?: {
    id?: string
    content?: Array<{ type: string; text?: string; name?: string; id?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean }>
  }
}
