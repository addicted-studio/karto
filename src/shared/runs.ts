import type { ConnectionKind, HelperRecord } from './helpers'
import type { RevisionStamp } from './tasks'

export const RUN_STATUSES = [
  'queued',
  'starting',
  'running',
  'awaiting_input',
  // Handed to an agent Karto cannot watch (a Grok Bot routine). Accepted, not confirmed done.
  'delivered',
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
  'unknown',
] as const

export type RunStatus = (typeof RUN_STATUSES)[number]

/** Runs Karto keeps going at once across all helpers. Each helper has its own, lower limit. */
export const APP_RUN_LIMIT = 3

export type ActivityTone = 'working' | 'waiting' | 'idle' | 'unknown'

export type ActivityLabel = 'Working' | 'Waiting' | 'Idle' | 'Unknown'

export interface PlanStep {
  step: string
  status: 'pending' | 'inProgress' | 'completed'
}

export interface RunRecord {
  id: string
  vaultId: string
  taskId: string
  helperId: string
  adapter: ConnectionKind
  status: RunStatus
  threadId: string | null
  turnId: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  finishedAt: string | null
  instructions: string
  contextPaths: string[]
  prompt: string
  summary: string
  errorCode: string | null
  errorMessage: string | null
  taskRevision: RevisionStamp
  taskTitle: string
  taskBody: string
  diverged: boolean
  plan: PlanStep[]
  scratchPath: string | null
}

export interface PublicEvent {
  eventId: string
  at: string
  type: string
  label: string
}

export interface ProposalRecord {
  id: string
  runId: string
  path: string
  kind: 'update' | 'add' | 'delete'
  baseHash: string
  baseRevision: RevisionStamp | null
  beforeText: string
  afterText: string
  diff: string
  reason: string
  applicable: boolean
  status: 'pending' | 'accepted' | 'rejected'
  createdAt: string
  decidedAt: string | null
  conflictMessage: string | null
}

export interface SubagentRecord {
  id: string
  runId: string
  parentId: string | null
  name: string
  role: string
  status: string
  lastAction: string
  updatedAt: string
  result: string | null
}

export interface PendingQuestion {
  id: string
  prompt: string
  options: string[]
}

export interface PendingRequest {
  runId: string
  requestId: number
  kind: 'approval' | 'question' | 'unsupported'
  title: string
  detail: string
  questions: PendingQuestion[]
}

export interface ActivityCard {
  helperId: string
  name: string
  connection: ConnectionKind
  tone: ActivityTone
  label: ActivityLabel
  taskId: string | null
  taskTitle: string | null
  detail: string | null
  stepText: string | null
  stepsDone: number
  stepsTotal: number
  indeterminate: boolean
  /** The work happens where Karto cannot watch it (a Grok Bot), so no progress is drawn. */
  unobserved: boolean
}

export interface AttentionItem {
  runId: string
  taskId: string
  helperId: string
  kind: 'failed' | 'unknown' | 'review' | 'stopped_waiting'
  message: string
  helperName: string
  taskTitle: string
}

export interface ActivitySnapshot {
  helpers: HelperRecord[]
  cards: ActivityCard[]
  pending: PendingRequest | null
  attention: AttentionItem[]
  waiting: Array<{ runId: string; taskId: string; helperName: string; taskTitle: string }>
  recent: Array<{ runId: string; taskId: string; status: RunStatus }>
}

export interface RunDetail {
  run: RunRecord
  events: PublicEvent[]
  proposals: ProposalRecord[]
  subagents: SubagentRecord[]
  pending: PendingRequest | null
}

export function isRunStatus(value: unknown): value is RunStatus {
  return typeof value === 'string' && (RUN_STATUSES as readonly string[]).includes(value)
}

export function isOpenRun(status: RunStatus): boolean {
  return status === 'queued' || status === 'starting' || status === 'running' || status === 'awaiting_input' || status === 'delivered' || status === 'unknown'
}

/** Runs going on this Mac right now. Quitting Karto would stop them. */
export function isLocalWork(status: RunStatus): boolean {
  return status === 'starting' || status === 'running' || status === 'awaiting_input'
}

export function activityTone(status: RunStatus | null): ActivityTone {
  if (status === 'starting' || status === 'running') return 'working'
  if (status === 'queued' || status === 'awaiting_input' || status === 'delivered') return 'waiting'
  if (status === 'unknown') return 'unknown'
  return 'idle'
}

export function activityLabel(tone: ActivityTone): ActivityLabel {
  if (tone === 'working') return 'Working'
  if (tone === 'waiting') return 'Waiting'
  if (tone === 'unknown') return 'Unknown'
  return 'Idle'
}

export function terminalSuccess(status: RunStatus): boolean {
  return status === 'succeeded'
}

export function publicEventLabel(type: string, payload: unknown): string | null {
  if (type.startsWith('claude/')) return claudeEventLabel(type, payload)
  if (type === 'grok/sent') return 'Sent to the bot'
  if (type === 'grok/result') return 'Result attached'
  if (type === 'grok/closed') return 'Closed without a result'
  if (type.startsWith('item/reasoning')) return null
  if (type === 'item/agentMessage/delta' || type === 'thread/started' || type === 'turn/started') return null
  if (type === 'turn/plan/updated') return 'Updated the plan'
  if (type === 'turn/diff/updated' || type === 'item/fileChange/patchUpdated') return 'Prepared a change for review'
  if (type === 'turn/completed') {
    const status = turnStatusOf(payload)
    if (status === 'interrupted') return 'Stopped'
    if (status === 'failed') return 'Could not finish'
    return 'Finished'
  }
  if (type.includes('requestApproval') || type === 'execCommandApproval' || type === 'applyPatchApproval') {
    return 'Waiting for you'
  }
  if (type === 'item/tool/requestUserInput') return 'Asked a question'
  if (type === 'error') return 'Reported a problem'
  if (type === 'item/started' || type === 'item/completed') {
    const item = itemOf(payload)
    if (!item) return null
    if (item.type === 'reasoning') return null
    if (item.type === 'agentMessage') return null
    if (item.type === 'commandExecution') return type === 'item/started' ? 'Running a command' : 'Finished a command'
    if (item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity') {
      return type === 'item/started' ? 'Started a nested agent' : 'A nested agent finished'
    }
    if (item.type === 'fileChange') return 'Prepared a file change'
    return null
  }
  return null
}

/** Events the Claude adapter stores. Text is the run's reply, not a timeline step. */
function claudeEventLabel(type: string, payload: unknown): string | null {
  const record = payload && typeof payload === 'object' ? payload as { name?: unknown; isError?: unknown } : {}
  if (type === 'claude/init') return 'Started'
  if (type === 'claude/approval') return 'Waiting for you'
  if (type === 'claude/question') return 'Asked a question'
  if (type === 'claude/result') return record.isError === true ? 'Could not finish' : 'Finished'
  if (type !== 'claude/tool') return null
  const name = typeof record.name === 'string' ? record.name : ''
  if (name === 'Edit' || name === 'Write' || name === 'MultiEdit' || name === 'NotebookEdit') return 'Prepared a file change'
  if (name === 'Read' || name === 'Glob' || name === 'Grep' || name === 'LS') return 'Read files'
  if (name === 'Bash') return 'Running a command'
  if (name === 'TodoWrite') return 'Updated the plan'
  if (name === 'Agent' || name === 'Task') return 'Started a nested agent'
  if (name === 'WebSearch' || name === 'WebFetch') return 'Looked something up'
  if (name === 'AskUserQuestion') return null
  return 'Used a tool'
}

function turnStatusOf(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const turn = (payload as { turn?: { status?: string } }).turn
  return typeof turn?.status === 'string' ? turn.status : null
}

function itemOf(payload: unknown): { type?: string } | null {
  if (!payload || typeof payload !== 'object') return null
  const item = (payload as { item?: { type?: string } }).item
  return item ?? null
}

export function planProgress(plan: readonly PlanStep[]): { done: number; total: number; current: string | null } {
  const total = plan.length
  const done = plan.filter((step) => step.status === 'completed').length
  const current = plan.find((step) => step.status === 'inProgress')?.step ?? plan.find((step) => step.status === 'pending')?.step ?? null
  return { done, total, current }
}
