import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { validateClientMessage } from './schema-check'
import { redact } from './client'

export interface CodexWireMessage {
  id?: number
  method?: string
  params?: unknown
  result?: unknown
  error?: { code?: number; message?: string }
}

export interface CodexSessionHandlers {
  onNotification: (message: CodexWireMessage) => void
  onServerRequest: (message: CodexWireMessage & { id: number; method: string }) => void
  onExit: (code: number | null) => void
}

/**
 * One app-server process. Outgoing client requests are checked against the
 * generated JSON schema before they are written. Approval responses are not
 * sent from here; the caller decides.
 */
export class CodexSession {
  private child: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private pending = new Map<number, { resolve: (message: CodexWireMessage) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()
  private exited: Error | null = null

  constructor(private readonly handlers: CodexSessionHandlers) {}

  async start(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    this.child = spawn(command, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    })
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', () => {
      // stderr is kept off the event log; a crash still arrives as exit.
    })
    const lines = createInterface({ input: this.child.stdout })
    lines.on('line', (line) => this.onLine(line))
    this.child.on('error', (error) => this.failPending(error))
    this.child.on('exit', (code) => {
      const error = new Error(`codex app-server exited (${code ?? 'null'})`)
      this.exited = error
      this.failPending(error)
      this.handlers.onExit(code)
    })
    if (this.child.exitCode !== null) {
      throw new Error(`codex app-server exited immediately (${this.child.exitCode})`)
    }
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<CodexWireMessage> {
    const id = this.nextId++
    const message = { id, method, params }
    this.send(message, true)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`timeout waiting for ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
    })
  }

  notify(method: string, params: unknown): void {
    this.send({ method, params }, true)
  }

  respond(id: number, result: unknown): void {
    this.write({ id, result })
  }

  rejectRequest(id: number, message: string): void {
    this.write({ id, error: { code: -32601, message } })
  }

  stop(): void {
    if (!this.child || this.child.killed || this.child.exitCode !== null) return
    this.child.kill()
  }

  private send(message: { id?: number; method: string; params: unknown }, validate: boolean): void {
    if (this.exited) throw this.exited
    if (validate) {
      const checked = validateClientMessage(message)
      if (!checked.ok) {
        throw new Error(`Refusing to send ${message.method}: ${checked.errors}`)
      }
    }
    this.write(message)
  }

  private write(message: unknown): void {
    if (!this.child || this.child.exitCode !== null) {
      throw this.exited ?? new Error('codex app-server is not running')
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  private onLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return
    let message: CodexWireMessage
    try {
      message = JSON.parse(trimmed) as CodexWireMessage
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
    if (typeof message.method === 'string' && typeof message.id === 'number') {
      this.handlers.onServerRequest({ ...message, id: message.id, method: message.method })
      return
    }
    if (typeof message.method === 'string') this.handlers.onNotification(message)
  }

  private failPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}

export function redacted(text: string): string {
  return redact(text)
}
