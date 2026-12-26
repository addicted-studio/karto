import { createServer, type IncomingMessage, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createHelper, loadWorkspace } from '../src/domain/workspace'
import { attachResult, leaveRun, listRuns, readRunDetail, recoverAbandonedRuns, resetRunsForTests, startRun } from '../src/agents/run-loop'
import type { GrokWebhook } from '../src/agents/grok/run'
import { buildActivity } from '../src/agents/activity'
import { TASK_ID, writeVault } from './support/fixture-vault'

const CRLF_TASK_ID = '44444444-4444-4444-8444-444444444444'
const KEY = 'grok-routine-key-for-tests'
const NOTE = 'Notes/plain.md'
const roots: string[] = []
const servers: Server[] = []

interface Paths { vault: string; support: string }
interface Seen { headers: IncomingMessage['headers']; body: Record<string, unknown> }

function temp(): Paths {
  const root = mkdtempSync(join(tmpdir(), 'flow-grok-'))
  roots.push(root)
  const vault = join(root, 'vault')
  writeVault(vault)
  return { vault, support: join(root, 'support') }
}

/** A stand-in for a Grok Bot routine webhook. `reply` decides each answer; `seen` keeps what arrived. */
async function routine(reply: (seen: Seen) => number | 'hang'): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = []
  const server = createServer((request, response) => {
    let text = ''
    request.on('data', (chunk) => { text += chunk })
    request.on('end', () => {
      const entry = { headers: request.headers, body: JSON.parse(text) as Record<string, unknown> }
      seen.push(entry)
      const status = reply(entry)
      if (status === 'hang') return
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end('{}')
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/routines/market/webhook`, seen }
}

function helper(paths: Paths, chatUrl: string | null = 'https://grok.com/chat/market-bot'): string {
  const created = createHelper({ vaultRoot: paths.vault, supportDirectory: paths.support }, {
    name: 'Scout',
    role: 'Researcher',
    connection: 'grok',
    projectIds: [],
    workingFolder: null,
    instructions: 'Find three sources.',
    model: null,
    parallelLimit: 1,
    autoPickup: false,
    grok: { botName: 'Market Scout', chatUrl },
  })
  if (!created.ok || !created.createdHelperId) throw new Error(created.message ?? 'helper')
  return created.createdHelperId
}

function deps(paths: Paths, hook: GrokWebhook | null, timeoutMs = 8_000) {
  return { vaultRoot: paths.vault, supportDirectory: paths.support, timeoutMs, grokWebhook: () => hook }
}

function task(paths: Paths, id: string) {
  return loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).tasks.find((item) => item.id === id)
}

afterEach(async () => {
  resetRunsForTests()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Grok Bot through a routine webhook', () => {
  it('sends one task to the named bot, marks it handed over but not done, and takes the result by hand', async () => {
    const paths = temp()
    const hook = await routine(() => 200)
    const scout = helper(paths)
    const started = await startRun(deps(paths, { url: hook.url, key: KEY }), { taskId: TASK_ID, helperId: scout, contextPaths: [NOTE] })
    expect(started).toMatchObject({ ok: true, code: 'delivered' })

    expect(hook.seen).toHaveLength(1)
    const request = hook.seen[0]!
    expect(request.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(request.headers['content-type']).toBe('application/json')
    expect(request.body).toMatchObject({ source: 'karto', run_id: started.runId, task_id: TASK_ID, bot: 'Market Scout', title: 'Research market opportunities', instructions: 'Find three sources.' })
    expect(request.body.attachments).toEqual([{ path: NOTE, text: expect.stringContaining('A plain note.') }])
    expect(String(request.body.reply)).toContain(started.runId!)

    const run = listRuns(paths.vault, paths.support)[0]!
    expect(run.status).toBe('delivered')
    expect(run.adapter).toBe('grok')
    expect(run.summary).toContain('confirms only that the run started')
    expect(readRunDetail(paths.vault, paths.support, run.id)?.events.map((event) => event.label)).toEqual(['Sent to the bot'])
    expect(task(paths, TASK_ID)?.status).toBe('in_progress')
    const card = buildActivity({ helpers: loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).helpers, runs: listRuns(paths.vault, paths.support), taskTitles: new Map() }).cards[0]
    expect(card).toMatchObject({ label: 'Waiting', unobserved: true, indeterminate: false })
    expect(card?.detail).toContain('bot’s chat')
    expect(loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).helpers[0]?.observed).toMatchObject({ start: true, liveEvents: false, resultDelivery: false, interrupt: false })

    // A delivered run does not hold the helper: the next task goes out right away.
    const second = await startRun(deps(paths, { url: hook.url, key: KEY }), { taskId: CRLF_TASK_ID, helperId: scout, contextPaths: [] })
    expect(second.code).toBe('delivered')
    // The same task is not sent twice while it waits for a result.
    const again = await startRun(deps(paths, { url: hook.url, key: KEY }), { taskId: TASK_ID, helperId: scout, contextPaths: [] })
    expect(again.code).toBe('busy')
    expect(hook.seen).toHaveLength(2)

    // A restart leaves a delivered run as it is.
    resetRunsForTests()
    recoverAbandonedRuns(paths.vault, paths.support)
    expect(listRuns(paths.vault, paths.support).find((item) => item.id === run.id)?.status).toBe('delivered')

    expect(attachResult(deps(paths, null), run.id, '   ').code).toBe('empty')
    expect(attachResult(deps(paths, null), run.id, 'Three sources: A, B, C.').ok).toBe(true)
    const done = listRuns(paths.vault, paths.support).find((item) => item.id === run.id)!
    expect(done.status).toBe('succeeded')
    expect(done.summary).toBe('Three sources: A, B, C.')
    expect(task(paths, TASK_ID)?.status).toBe('review')

    expect(leaveRun(deps(paths, null), second.runId!).ok).toBe(true)
    const closed = listRuns(paths.vault, paths.support).find((item) => item.id === second.runId)!
    expect(closed.status).toBe('cancelled')
    expect(closed.errorMessage).toContain('did not send it again')
    expect(hook.seen).toHaveLength(2)
  })

  it('treats any answer but 200 as not started', async () => {
    const paths = temp()
    const hook = await routine(() => 401)
    const started = await startRun(deps(paths, { url: hook.url, key: 'old-key' }), { taskId: TASK_ID, helperId: helper(paths), contextPaths: [] })
    expect(started.ok).toBe(false)
    expect(started.code).toBe('webhook_401')
    expect(started.message).toContain('Copy the current key')
    expect(listRuns(paths.vault, paths.support)[0]?.status).toBe('failed')
    expect(task(paths, TASK_ID)?.status).toBe('backlog')
  })

  it('says unknown, not failed, when the routine may have started, and does not send again', async () => {
    const paths = temp()
    const hook = await routine(() => 'hang')
    const scout = helper(paths)
    const started = await startRun(deps(paths, { url: hook.url, key: KEY }, 400), { taskId: TASK_ID, helperId: scout, contextPaths: [] })
    expect(started.code).toBe('no_answer')
    const run = listRuns(paths.vault, paths.support)[0]!
    expect(run.status).toBe('unknown')
    expect(run.errorMessage).toContain('may have started')
    const retry = await startRun(deps(paths, { url: hook.url, key: KEY }), { taskId: TASK_ID, helperId: scout, contextPaths: [] })
    expect(retry.code).toBe('busy')
    expect(hook.seen).toHaveLength(1)
    // The bot did run after all: its result can still be attached.
    expect(attachResult(deps(paths, null), run.id, 'Found it.').ok).toBe(true)
    expect(listRuns(paths.vault, paths.support)[0]?.status).toBe('succeeded')
  })

  it('reports a webhook it could not reach as not sent', async () => {
    const paths = temp()
    const hook = await routine(() => 200)
    const closed = hook.url
    servers.pop()!.close()
    await new Promise((resolve) => setTimeout(resolve, 50))
    const started = await startRun(deps(paths, { url: closed, key: KEY }), { taskId: TASK_ID, helperId: helper(paths), contextPaths: [] })
    expect(started.code).toBe('send_failed')
    expect(started.message).toContain('Nothing was sent')
    expect(listRuns(paths.vault, paths.support)[0]?.status).toBe('failed')
  })

  it('refuses to start without a webhook and stores nothing', async () => {
    const paths = temp()
    const started = await startRun(deps(paths, null), { taskId: TASK_ID, helperId: helper(paths), contextPaths: [] })
    expect(started.code).toBe('no_webhook')
    expect(started.message).toContain('Market Scout')
    expect(listRuns(paths.vault, paths.support)).toEqual([])
  })

  it('keeps a Grok helper tied to one named bot', () => {
    const paths = temp()
    const options = { vaultRoot: paths.vault, supportDirectory: paths.support }
    const base = { name: 'Scout', role: '', connection: 'grok' as const, projectIds: [], workingFolder: null, instructions: '', model: null, parallelLimit: 1, autoPickup: false }
    expect(createHelper(options, { ...base, grok: null }).code).toBe('invalid_bot')
    expect(createHelper(options, { ...base, grok: { botName: 'Scout', chatUrl: 'http://grok.com/chat' } }).code).toBe('invalid_chat_url')
    const saved = createHelper(options, { ...base, grok: { botName: ' Market Scout ', chatUrl: null } })
    expect(saved.ok).toBe(true)
    expect(loadWorkspace(options).helpers[0]?.grok).toEqual({ botName: 'Market Scout', chatUrl: null })
  })
})
