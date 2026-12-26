import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { CODEX_METHODS } from './methods'
import {
  accountReadParams,
  initializeParams,
  initializedNotification,
  threadStartParams,
  turnInterruptParams,
  turnStartParams,
} from './wire'
import type {
  CodexAccountReadResult,
  CodexBlockerCode,
  CodexInitializeResult,
  CodexNotification,
  CodexProbeResult,
  CodexThread,
  CodexTurn,
} from './types'

interface JsonRpcResponse {
  id?: number
  method?: string
  result?: unknown
  error?: { code?: number; message?: string }
  params?: unknown
}

interface PendingRequest {
  resolve: (message: JsonRpcResponse) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export interface CodexSessionOptions {
  command: string
  args?: string[]
  cwd?: string
  prompt: string
  interrupt?: boolean
  timeoutMs?: number
  version?: string | null
}

export function resolveCodexCommand(env: NodeJS.ProcessEnv = process.env): { command: string; source: string } | null {
  const override = env.CODEX_BIN?.trim()
  if (override) return { command: override, source: 'CODEX_BIN' }
  const local = env.FLOW_CODEX_LOCAL?.trim()
  if (local) return { command: local, source: 'node_modules' }
  const which = spawnSync('sh', ['-c', 'command -v codex'], { encoding: 'utf8' })
  const found = which.stdout.trim()
  if (which.status === 0 && found.length > 0) return { command: found, source: 'PATH' }
  return null
}

export function codexVersion(command: string): { ok: true; version: string } | { ok: false; message: string } {
  const result = spawnSync(command, ['--version'], { encoding: 'utf8', timeout: 20_000 })
  if (result.error) return { ok: false, message: result.error.message }
  if (result.status !== 0) {
    return { ok: false, message: redact(result.stderr || result.stdout || `exit ${result.status}`) }
  }
  return { ok: true, version: (result.stdout || result.stderr).trim() }
}

export async function runCodexSession(options: CodexSessionOptions): Promise<CodexProbeResult> {
  const client = new CodexAppServer()
  const timeoutMs = options.timeoutMs ?? 60_000
  try {
    await client.start(options.command, options.args ?? ['app-server'], options.cwd)
    const initialized = await client.request(CODEX_METHODS.initialize, initializeParams(), Math.min(timeoutMs, 20_000))
    if (initialized.error) {
      return failure(options, client, 'rpc_error', initialized.error.message ?? 'initialize failed', initialized.error)
    }
    client.notify(initializedNotification().method, {})
    const accountMessage = await client.request(CODEX_METHODS.accountRead, accountReadParams(), Math.min(timeoutMs, 20_000))
    if (accountMessage.error) {
      return failure(options, client, 'rpc_error', accountMessage.error.message ?? 'account/read failed', accountMessage.error)
    }
    const account = (accountMessage.result ?? {}) as CodexAccountReadResult
    if (!account.account && account.requiresOpenaiAuth !== false) {
      return failure(
        options,
        client,
        'not_logged_in',
        'Codex app-server answered account/read with no account. No thread was started',
        account,
        account,
      )
    }

    const threadMessage = await client.request(CODEX_METHODS.threadStart, threadStartParams(options.cwd), timeoutMs)
    if (threadMessage.error) {
      return failure(options, client, 'rpc_error', threadMessage.error.message ?? 'thread/start failed', threadMessage.error, account)
    }
    const thread = ((threadMessage.result ?? {}) as { thread?: CodexThread }).thread
    if (!thread?.id) {
      return failure(options, client, 'protocol', 'thread/start returned no thread id', threadMessage.result, account)
    }

    const turnMessage = await client.request(CODEX_METHODS.turnStart, turnStartParams(thread.id, options.prompt), timeoutMs)
    if (turnMessage.error) {
      return failure(options, client, 'rpc_error', turnMessage.error.message ?? 'turn/start failed', turnMessage.error, account)
    }
    const turn = ((turnMessage.result ?? {}) as { turn?: CodexTurn }).turn
    if (!turn?.id) {
      return failure(options, client, 'protocol', 'turn/start returned no turn id', turnMessage.result, account)
    }

    if (options.interrupt) {
      const interrupted = await client.request(
        CODEX_METHODS.turnInterrupt,
        turnInterruptParams(thread.id, turn.id),
        timeoutMs,
      )
      if (interrupted.error) {
        return failure(options, client, 'rpc_error', interrupted.error.message ?? 'turn/interrupt failed', interrupted.error, account)
      }
    }

    const final = await client.waitForTurnCompleted(turn.id, timeoutMs)
    if (!final) {
      return failure(options, client, 'timeout', `No turn/completed event arrived within ${timeoutMs}ms`, null, account)
    }
    const status = turnStatus(final)
    return {
      ok: true,
      command: options.command,
      version: options.version ?? null,
      initialize: (initialized.result ?? {}) as CodexInitializeResult,
      account,
      threadId: thread.id,
      turnId: turn.id,
      finalStatus: status,
      events: client.notifications,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const code = message.includes('timeout') ? 'timeout' : message.includes('exited') ? 'interrupted_by_exit' : 'protocol'
    return failure(options, client, code, message)
  } finally {
    client.stop()
  }
}

class CodexAppServer {
  notifications: CodexNotification[] = []
  stderr = ''
  private process: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private pending = new Map<number, PendingRequest>()
  private waiters: Array<(note: CodexNotification) => void> = []

  async start(command: string, args: string[], cwd?: string): Promise<void> {
    this.process = spawn(command, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })
    this.process.stderr.setEncoding('utf8')
    this.process.stderr.on('data', (chunk: string) => {
      this.stderr = redact(`${this.stderr}${chunk}`).slice(-4000)
    })
    const lines = createInterface({ input: this.process.stdout })
    lines.on('line', (line) => this.onLine(line))
    const failPending = (error: Error): void => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(error)
      }
      this.pending.clear()
    }
    this.process.on('error', (error) => failPending(error))
    this.process.on('exit', (code) => {
      failPending(new Error(`codex app-server exited (${code ?? 'null'})`))
    })
    if (this.process.exitCode !== null) {
      throw new Error(`codex app-server exited immediately (${this.process.exitCode})`)
    }
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<JsonRpcResponse> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`timeout waiting for ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.send({ method, id, params })
    })
  }

  notify(method: string, params: unknown): void {
    this.send({ method, params })
  }

  waitForTurnCompleted(turnId: string, timeoutMs: number): Promise<CodexNotification | null> {
    const existing = this.notifications.find((note) => note.method === 'turn/completed' && matchesTurn(note, turnId))
    if (existing) return Promise.resolve(existing)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((waiter) => waiter !== onNote)
        resolve(null)
      }, timeoutMs)
      const onNote = (note: CodexNotification): void => {
        if (note.method === 'turn/completed' && matchesTurn(note, turnId)) {
          clearTimeout(timer)
          this.waiters = this.waiters.filter((waiter) => waiter !== onNote)
          resolve(note)
        }
      }
      this.waiters.push(onNote)
    })
  }

  stop(): void {
    if (!this.process || this.process.killed) return
    this.process.kill()
  }

  private send(message: unknown): void {
    this.process?.stdin.write(`${JSON.stringify(message)}\n`)
  }

  private onLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return
    let message: JsonRpcResponse
    try {
      message = JSON.parse(trimmed) as JsonRpcResponse
    } catch {
      return
    }
    if (typeof message.id === 'number' && message.method === undefined && (message.result !== undefined || message.error !== undefined)) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(message.id)
      pending.resolve(message)
      return
    }
    if (typeof message.method === 'string') {
      const note: CodexNotification = {
        method: message.method,
        params: message.params ?? null,
        id: typeof message.id === 'number' ? message.id : undefined,
        receivedAt: new Date().toISOString(),
      }
      this.notifications.push(note)
      for (const waiter of [...this.waiters]) waiter(note)
    }
  }
}

function matchesTurn(note: CodexNotification, turnId: string): boolean {
  const params = note.params
  if (!params || typeof params !== 'object') return false
  const turn = (params as { turn?: { id?: string } }).turn
  return turn?.id === turnId || (params as { turnId?: string }).turnId === turnId
}

function turnStatus(note: CodexNotification): string | null {
  const params = note.params
  if (!params || typeof params !== 'object') return null
  const turn = (params as { turn?: { status?: string } }).turn
  return turn?.status ?? null
}

function failure(
  options: CodexSessionOptions,
  client: CodexAppServer,
  code: CodexBlockerCode,
  message: string,
  detail?: unknown,
  account?: CodexAccountReadResult,
): CodexProbeResult {
  return {
    ok: false,
    command: options.command,
    version: options.version ?? null,
    blocker: {
      code,
      message: redact(message),
      detail: detail === undefined ? (client.stderr ? { stderr: client.stderr } : undefined) : detail,
    },
    events: client.notifications,
    account,
  }
}

export function redact(text: string): string {
  return text.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-[redacted]')
}
