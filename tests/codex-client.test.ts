import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { capabilitiesFromObservedEvents, UNVERIFIED_CAPABILITIES } from '../src/agents/capabilities'
import { runCodexSession } from '../src/agents/codex/client'
import { CODEX_DOCS_CHECKED_ON, CODEX_METHODS } from '../src/agents/codex/methods'
import { READ_ONLY_SANDBOX_MODE, READ_ONLY_SANDBOX_POLICY } from '../src/agents/codex/wire'
import { validateClientMessage } from './support/codex-wire-schema.mjs'

interface LoggedMessage {
  method: string
  params: unknown
  valid: boolean
  errors: string
}

const fakeServer = join(process.cwd(), 'tests/support/fake-app-server.mjs')

describe('Codex app-server client', () => {
  it('pins the stable method names checked on 2026-11-01', () => {
    expect(CODEX_DOCS_CHECKED_ON).toBe('2026-11-01')
    expect(CODEX_METHODS).toEqual({
      initialize: 'initialize',
      initialized: 'initialized',
      accountRead: 'account/read',
      threadStart: 'thread/start',
      turnStart: 'turn/start',
      turnInterrupt: 'turn/interrupt',
    })
    const requests = readFileSync('schemas/codex/ClientRequest.ts', 'utf8')
    const notifications = readFileSync('schemas/codex/ClientNotification.ts', 'utf8')
    for (const method of Object.values(CODEX_METHODS)) {
      const source = method === 'initialized' ? notifications : requests
      expect(source).toContain(`"method": "${method}"`)
    }
  })

  it('does not start a thread when account/read has no account', async () => {
    const logPath = join(mkdtempSync(join(tmpdir(), 'flow-codex-')), 'methods.json')
    const result = await runCodexSession({
      command: process.execPath,
      args: [fakeServer, logPath],
      cwd: tmpdir(),
      prompt: 'Reply with exactly: pong',
      timeoutMs: 5_000,
      version: 'fake',
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.blocker.code).toBe('not_logged_in')
    const messages = readLog(logPath)
    expect(messages.map((entry) => entry.method)).toEqual(['initialize', 'initialized', 'account/read'])
    expect(messages.every((entry) => entry.valid)).toBe(true)
    expect(messages.map((entry) => entry.method)).not.toContain('thread/start')
    expect(UNVERIFIED_CAPABILITIES.start).toBe(false)
  })

  it('streams events from a protocol fixture and can interrupt', async () => {
    const completedLog = join(mkdtempSync(join(tmpdir(), 'flow-codex-')), 'methods.json')
    const completed = await runCodexSession({
      command: process.execPath,
      args: [fakeServer, completedLog],
      cwd: tmpdir(),
      prompt: 'Reply with exactly: pong',
      timeoutMs: 5_000,
      version: 'fake',
    })
    expect(completed.ok).toBe(false)

    const loggedIn = await runWithMode('1', 'complete', false)
    expect(loggedIn.result.ok).toBe(true)
    expect(loggedIn.messages.every((entry) => entry.valid)).toBe(true)
    expect(messageParams(loggedIn.messages, 'thread/start').sandbox).toBe(READ_ONLY_SANDBOX_MODE)
    expect(messageParams(loggedIn.messages, 'turn/start').sandboxPolicy).toEqual(READ_ONLY_SANDBOX_POLICY)
    expect(messageParams(loggedIn.messages, 'turn/start').approvalPolicy).toBe('never')
    if (loggedIn.result.ok) {
      expect(loggedIn.result.finalStatus).toBe('completed')
      expect(loggedIn.result.events.map((event) => event.method)).toContain('item/agentMessage/delta')
      expect(capabilitiesFromObservedEvents(loggedIn.result.events.map((event) => event.method), loggedIn.result.finalStatus).subagentTree).toBe(false)
      expect(capabilitiesFromObservedEvents(loggedIn.result.events.map((event) => event.method), loggedIn.result.finalStatus).resultDelivery).toBe(true)
    }

    const interrupted = await runWithMode('1', 'interrupt', true)
    expect(interrupted.result.ok).toBe(true)
    expect(interrupted.messages.every((entry) => entry.valid)).toBe(true)
    expect(interrupted.messages.map((entry) => entry.method)).toContain('turn/interrupt')
    if (interrupted.result.ok) {
      expect(interrupted.result.finalStatus).toBe('interrupted')
      expect(capabilitiesFromObservedEvents(interrupted.result.events.map((event) => event.method), interrupted.result.finalStatus).interrupt).toBe(true)
    }
  })

  it('rejects the camelCase sandbox mode the server refused', () => {
    const camelMode = validateClientMessage({
      id: 1,
      method: 'thread/start',
      params: { cwd: '/tmp', approvalPolicy: 'never', sandbox: 'readOnly' },
    })
    expect(camelMode.ok).toBe(false)
    expect(camelMode.errors).toContain('sandbox')

    const kebabMode = validateClientMessage({
      id: 1,
      method: 'thread/start',
      params: { cwd: '/tmp', approvalPolicy: 'never', sandbox: 'read-only' },
    })
    expect(kebabMode.ok).toBe(true)

    const kebabPolicy = validateClientMessage({
      id: 2,
      method: 'turn/start',
      params: {
        threadId: 'thr_test',
        input: [{ type: 'text', text: 'pong' }],
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'read-only' },
      },
    })
    expect(kebabPolicy.ok).toBe(false)

    const camelPolicy = validateClientMessage({
      id: 2,
      method: 'turn/start',
      params: {
        threadId: 'thr_test',
        input: [{ type: 'text', text: 'pong', text_elements: [] }],
        approvalPolicy: 'on-request',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
      },
    })
    expect(camelPolicy.ok).toBe(true)
  })
})

async function runWithMode(loggedIn: string, mode: string, interrupt: boolean) {
  const logPath = join(mkdtempSync(join(tmpdir(), 'flow-codex-')), 'messages.json')
  const previousLoggedIn = process.env.FAKE_LOGGED_IN
  const previousMode = process.env.FAKE_MODE
  process.env.FAKE_LOGGED_IN = loggedIn
  process.env.FAKE_MODE = mode
  try {
    const result = await runCodexSession({
      command: process.execPath,
      args: [fakeServer, logPath],
      cwd: tmpdir(),
      prompt: 'Reply with exactly: pong',
      interrupt,
      // Room for a loaded machine running the whole suite in parallel; the fake server answers at once.
      timeoutMs: 15_000,
      version: 'fake',
    })
    return { result, messages: readLog(logPath) }
  } finally {
    if (previousLoggedIn === undefined) delete process.env.FAKE_LOGGED_IN
    else process.env.FAKE_LOGGED_IN = previousLoggedIn
    if (previousMode === undefined) delete process.env.FAKE_MODE
    else process.env.FAKE_MODE = previousMode
  }
}

function readLog(logPath: string): LoggedMessage[] {
  return JSON.parse(readFileSync(logPath, 'utf8')) as LoggedMessage[]
}

function messageParams(messages: LoggedMessage[], method: string): Record<string, unknown> {
  const found = messages.find((entry) => entry.method === method)
  expect(found?.valid).toBe(true)
  return (found?.params ?? {}) as Record<string, unknown>
}
