export interface CodexClientInfo {
  name: string
  title: string
  version: string
}

export interface CodexInitializeResult {
  userAgent?: string
  platformFamily?: string
  platformOs?: string
}

export interface CodexAccount {
  type?: string
  email?: string | null
  planType?: string | null
  credentialSource?: string
}

export interface CodexAccountReadResult {
  account: CodexAccount | null
  requiresOpenaiAuth?: boolean
}

export interface CodexThread {
  id: string
  sessionId?: string
  ephemeral?: boolean
  preview?: string
  modelProvider?: string
}

export interface CodexTurn {
  id: string
  status?: string
  items?: unknown[]
  error?: unknown
}

export interface CodexNotification {
  method: string
  params: unknown
  id?: number
  receivedAt: string
}

export type CodexBlockerCode =
  | 'cli_not_found'
  | 'cli_failed'
  | 'not_logged_in'
  | 'rpc_error'
  | 'timeout'
  | 'protocol'
  | 'interrupted_by_exit'

export interface CodexBlocker {
  code: CodexBlockerCode
  message: string
  detail?: unknown
}

export interface CodexProbeSuccess {
  ok: true
  command: string
  version: string | null
  initialize: CodexInitializeResult
  account: CodexAccountReadResult
  threadId: string
  turnId: string
  finalStatus: string | null
  events: CodexNotification[]
}

export interface CodexProbeFailure {
  ok: false
  command: string | null
  version: string | null
  blocker: CodexBlocker
  events: CodexNotification[]
  account?: CodexAccountReadResult
}

export type CodexProbeResult = CodexProbeSuccess | CodexProbeFailure
