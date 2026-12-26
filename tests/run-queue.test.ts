import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createHelper, createTask, loadWorkspace, updateTask } from '../src/domain/workspace'
import { readVaultId } from '../src/domain/flow-store'
import { interruptRun, leaveRun, listRuns, pumpQueue, recoverAbandonedRuns, resetRunsForTests, startRun } from '../src/agents/run-loop'
import { openRunStore, runsDatabasePath } from '../src/runs/database'
import type { RunRecord } from '../src/shared/runs'
import { isOpenRun } from '../src/shared/runs'
import { buildActivity } from '../src/agents/activity'
import { TASK_ID, writeVault } from './support/fixture-vault'

const CRLF_TASK_ID = '44444444-4444-4444-8444-444444444444'
const roots: string[] = []
const fakeScript = join(import.meta.dirname, 'support', 'fake-app-server.mjs')

interface Paths { vault: string; support: string; control: string; log: string }

function temp(): Paths {
  const root = mkdtempSync(join(tmpdir(), 'flow-queue-'))
  roots.push(root)
  const vault = join(root, 'vault')
  writeVault(vault)
  return { vault, support: join(root, 'support'), control: join(root, 'control.json'), log: join(root, 'wire.json') }
}

function control(paths: Paths, mode: string): void {
  writeFileSync(paths.control, JSON.stringify({ loggedIn: true, mode }))
}

function deps(paths: Paths, extra: { appRunLimit?: number } = {}) {
  return {
    vaultRoot: paths.vault,
    supportDirectory: paths.support,
    timeoutMs: 8_000,
    env: {
      ...process.env,
      FLOW_CODEX_COMMAND: process.execPath,
      FLOW_CODEX_ARGS: JSON.stringify([fakeScript, paths.log]),
      FAKE_CONTROL: paths.control,
    },
    ...extra,
  }
}

function helper(paths: Paths, name: string, parallelLimit = 1, autoPickup = false): string {
  const created = createHelper({ vaultRoot: paths.vault, supportDirectory: paths.support }, {
    name,
    role: 'Editor',
    connection: 'codex',
    projectIds: [],
    workingFolder: null,
    instructions: '',
    model: null,
    parallelLimit,
    autoPickup,
    grok: null,
  })
  if (!created.ok || !created.createdHelperId) throw new Error(created.message ?? 'helper')
  return created.createdHelperId
}

function task(paths: Paths, title: string): string {
  const created = createTask({ vaultRoot: paths.vault, supportDirectory: paths.support }, {
    title,
    body: '',
    area: 'work',
    projectId: null,
    status: 'backlog',
    priority: 'p2',
    dueDate: null,
    inbox: false,
  })
  if (!created.ok || !created.createdTaskId) throw new Error(created.message ?? 'task')
  return created.createdTaskId
}

function assign(paths: Paths, taskId: string, helperId: string): void {
  const options = { vaultRoot: paths.vault, supportDirectory: paths.support }
  const current = loadWorkspace(options).tasks.find((item) => item.id === taskId)!
  const saved = updateTask(options, {
    id: current.id,
    title: current.title,
    body: current.body,
    area: current.area ?? 'work',
    projectId: current.projectId,
    status: current.status,
    priority: current.priority,
    dueDate: current.dueDate,
    inbox: current.inbox,
    assigneeId: helperId,
    expected: current.revision,
  })
  if (!saved.ok) throw new Error(saved.message ?? 'assign')
}

function run(paths: Paths, runId: string): RunRecord | undefined {
  return listRuns(paths.vault, paths.support).find((item) => item.id === runId)
}

async function until(paths: Paths, runId: string, check: (run: RunRecord) => boolean, label: string): Promise<RunRecord> {
  const started = Date.now()
  while (Date.now() - started < 8_000) {
    const current = run(paths, runId)
    if (current && check(current)) return current
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`run ${runId} never became ${label}: ${run(paths, runId)?.status}`)
}

const isStatus = (status: RunRecord['status']) => (current: RunRecord) => current.status === status
const finished = (current: RunRecord) => !isOpenRun(current.status)

afterEach(() => {
  resetRunsForTests()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('several helpers and a queue', () => {
  it('runs two helpers on independent tasks at the same time', async () => {
    const paths = temp()
    control(paths, 'release')
    const ada = helper(paths, 'Ada')
    const bo = helper(paths, 'Bo')
    const first = await startRun(deps(paths), { taskId: TASK_ID, helperId: ada, contextPaths: [] })
    const second = await startRun(deps(paths), { taskId: CRLF_TASK_ID, helperId: bo, contextPaths: [] })
    expect(first.code).toBe('ok')
    expect(second.code).toBe('ok')
    await until(paths, first.runId!, isStatus('running'), 'running')
    await until(paths, second.runId!, isStatus('running'), 'running')
    expect(listRuns(paths.vault, paths.support).filter((item) => item.status === 'running')).toHaveLength(2)
    control(paths, 'complete')
    expect((await until(paths, first.runId!, finished, 'finished')).status).toBe('succeeded')
    expect((await until(paths, second.runId!, finished, 'finished')).status).toBe('succeeded')
  })

  it('queues a task for a busy helper and starts it once the helper is free', async () => {
    const paths = temp()
    control(paths, 'release')
    const ada = helper(paths, 'Ada')
    const first = await startRun(deps(paths), { taskId: TASK_ID, helperId: ada, contextPaths: [] })
    await until(paths, first.runId!, isStatus('running'), 'running')
    const second = await startRun(deps(paths), { taskId: CRLF_TASK_ID, helperId: ada, contextPaths: [] })
    expect(second.ok).toBe(true)
    expect(second.code).toBe('queued')
    expect(second.message).toContain('Ada is busy')
    expect(run(paths, second.runId!)?.status).toBe('queued')
    expect(run(paths, second.runId!)?.threadId).toBeNull()
    const card = buildActivity({
      helpers: loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).helpers,
      runs: listRuns(paths.vault, paths.support),
      taskTitles: new Map(),
    }).cards[0]
    expect(card?.label).toBe('Working')
    expect(card?.taskId).toBe(TASK_ID)
    expect(card?.detail).toBe('1 waiting in the queue.')
    // Pressing Start again for a queued task does not add it twice.
    const again = await startRun(deps(paths), { taskId: CRLF_TASK_ID, helperId: ada, contextPaths: [] })
    expect(again.code).toBe('busy')
    expect(again.runId).toBe(second.runId)
    control(paths, 'complete')
    expect((await until(paths, first.runId!, finished, 'finished')).status).toBe('succeeded')
    const next = await until(paths, second.runId!, finished, 'finished')
    expect(next.status).toBe('succeeded')
    expect(next.startedAt).not.toBeNull()
    expect(next.startedAt! >= run(paths, first.runId!)!.finishedAt!).toBe(true)
  })

  it('lets one helper take more than one task when its limit allows', async () => {
    const paths = temp()
    control(paths, 'release')
    const ada = helper(paths, 'Ada', 2)
    const first = await startRun(deps(paths), { taskId: TASK_ID, helperId: ada, contextPaths: [] })
    const second = await startRun(deps(paths), { taskId: CRLF_TASK_ID, helperId: ada, contextPaths: [] })
    const third = await startRun(deps(paths), { taskId: task(paths, 'Third task'), helperId: ada, contextPaths: [] })
    expect([first.code, second.code, third.code]).toEqual(['ok', 'ok', 'queued'])
    control(paths, 'complete')
    for (const id of [first.runId!, second.runId!, third.runId!]) {
      expect((await until(paths, id, finished, 'finished')).status).toBe('succeeded')
    }
  })

  it('holds runs past the app limit even when their helpers are free', async () => {
    const paths = temp()
    control(paths, 'release')
    const ada = helper(paths, 'Ada')
    const bo = helper(paths, 'Bo')
    const limited = deps(paths, { appRunLimit: 1 })
    const first = await startRun(limited, { taskId: TASK_ID, helperId: ada, contextPaths: [] })
    const second = await startRun(limited, { taskId: CRLF_TASK_ID, helperId: bo, contextPaths: [] })
    expect(first.code).toBe('ok')
    expect(second.code).toBe('queued')
    control(paths, 'complete')
    await until(paths, first.runId!, finished, 'finished')
    expect((await until(paths, second.runId!, finished, 'finished')).status).toBe('succeeded')
  })

  it('stops one run without stopping the other', async () => {
    const paths = temp()
    control(paths, 'release')
    const ada = helper(paths, 'Ada')
    const bo = helper(paths, 'Bo')
    const first = await startRun(deps(paths), { taskId: TASK_ID, helperId: ada, contextPaths: [] })
    const second = await startRun(deps(paths), { taskId: CRLF_TASK_ID, helperId: bo, contextPaths: [] })
    await until(paths, first.runId!, isStatus('running'), 'running')
    await until(paths, second.runId!, isStatus('running'), 'running')
    const stopped = await interruptRun(deps(paths), first.runId!)
    expect(stopped.ok).toBe(true)
    expect((await until(paths, first.runId!, finished, 'finished')).status).toBe('interrupted')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(run(paths, second.runId!)?.status).toBe('running')
    control(paths, 'complete')
    expect((await until(paths, second.runId!, finished, 'finished')).status).toBe('succeeded')
  })

  it('takes a queued run out of the queue without sending it', async () => {
    const paths = temp()
    control(paths, 'release')
    const ada = helper(paths, 'Ada')
    const first = await startRun(deps(paths), { taskId: TASK_ID, helperId: ada, contextPaths: [] })
    const second = await startRun(deps(paths), { taskId: CRLF_TASK_ID, helperId: ada, contextPaths: [] })
    expect(second.code).toBe('queued')
    expect((await interruptRun(deps(paths), second.runId!)).ok).toBe(true)
    expect(run(paths, second.runId!)?.status).toBe('cancelled')
    expect(run(paths, second.runId!)?.errorMessage).toContain('never sent')
    control(paths, 'complete')
    await until(paths, first.runId!, finished, 'finished')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(run(paths, second.runId!)?.status).toBe('cancelled')
    expect(run(paths, second.runId!)?.startedAt).toBeNull()
  })

  it('after a crash, starts nothing again and keeps the queue waiting behind the unknown run', async () => {
    const paths = temp()
    control(paths, 'complete')
    const ada = helper(paths, 'Ada')
    const vaultId = readVaultId(paths.vault)!
    const stamp = '2026-11-01T00:00:00.000Z'
    const base = {
      vaultId,
      helperId: ada,
      adapter: 'codex' as const,
      turnId: null,
      updatedAt: stamp,
      finishedAt: null,
      instructions: '',
      contextPaths: [],
      prompt: 'Do the task.',
      summary: '',
      errorCode: null,
      errorMessage: null,
      taskRevision: { mtimeNs: '1', size: 1, sha256: 'abc' },
      taskBody: '',
      diverged: false,
      plan: [],
      scratchPath: null,
    }
    const store = openRunStore(runsDatabasePath(paths.support, vaultId))
    store.insertRun({ ...base, id: 'sent-before-crash', taskId: TASK_ID, status: 'running', threadId: 'thr_old', createdAt: stamp, startedAt: stamp, taskTitle: 'Research market opportunities' })
    store.insertRun({ ...base, id: 'queued-before-crash', taskId: CRLF_TASK_ID, status: 'queued', threadId: null, createdAt: '2026-11-01T00:00:01.000Z', startedAt: null, taskTitle: 'CRLF task' })
    store.close()

    // Karto starts again.
    resetRunsForTests()
    recoverAbandonedRuns(paths.vault, paths.support)
    await pumpQueue(deps(paths))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(run(paths, 'sent-before-crash')?.status).toBe('unknown')
    expect(run(paths, 'sent-before-crash')?.threadId).toBe('thr_old')
    expect(run(paths, 'queued-before-crash')?.status).toBe('queued')
    expect(existsSync(paths.log)).toBe(false)

    // Retrying the task that was sent does not send it again while its run is unknown.
    const retry = await startRun(deps(paths), { taskId: TASK_ID, helperId: ada, contextPaths: [] })
    expect(retry.code).toBe('busy')

    // Once the user leaves the unknown run, the queued one starts, exactly once.
    expect(leaveRun(deps(paths), 'sent-before-crash').ok).toBe(true)
    const next = await until(paths, 'queued-before-crash', finished, 'finished')
    expect(next.status).toBe('succeeded')
    const wire = JSON.parse(readFileSync(paths.log, 'utf8')) as Array<{ method: string }>
    expect(wire.filter((item) => item.method === 'thread/start')).toHaveLength(1)
    expect(listRuns(paths.vault, paths.support)).toHaveLength(2)
  })

  it('picks up an assigned Backlog task only for a helper with auto pickup on, and only once', async () => {
    const paths = temp()
    control(paths, 'error')
    const manual = helper(paths, 'Manual')
    const auto = helper(paths, 'Auto', 1, true)
    assign(paths, CRLF_TASK_ID, manual)
    assign(paths, TASK_ID, auto)
    await pumpQueue(deps(paths))
    const runs = listRuns(paths.vault, paths.support)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ taskId: TASK_ID, helperId: auto, contextPaths: [] })
    // The run fails. Auto pickup does not try the same task again.
    expect((await until(paths, runs[0]!.id, finished, 'finished')).status).toBe('failed')
    await pumpQueue(deps(paths))
    await pumpQueue(deps(paths))
    expect(listRuns(paths.vault, paths.support)).toHaveLength(1)
  })

  it('reads helpers saved by 0.1 with one task at a time and no auto pickup', () => {
    const paths = temp()
    helper(paths, 'Ada')
    const file = join(paths.vault, '.karto', 'helpers.json')
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { helpers: Array<Record<string, unknown>> }
    for (const entry of saved.helpers) {
      delete entry.parallel_limit
      delete entry.auto_pickup
    }
    writeFileSync(file, JSON.stringify(saved))
    const loaded = loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).helpers[0]
    expect(loaded?.parallelLimit).toBe(1)
    expect(loaded?.autoPickup).toBe(false)
  })
})

describe('run order within one second', () => {
  it('lists the run inserted last first, and events in arrival order', () => {
    const paths = temp()
    const ada = helper(paths, 'Ada')
    const vaultId = readVaultId(paths.vault)!
    const store = openRunStore(runsDatabasePath(paths.support, vaultId))
    const stamp = '2026-11-01T00:00:00Z'
    const base = {
      vaultId, taskId: TASK_ID, helperId: ada, adapter: 'codex' as const, threadId: null, turnId: null, createdAt: stamp, updatedAt: stamp,
      startedAt: null, finishedAt: null, instructions: '', contextPaths: [], prompt: '', summary: '', errorCode: null, errorMessage: null,
      taskRevision: { mtimeNs: '1', size: 1, sha256: 'abc' }, taskTitle: 'Research market opportunities', taskBody: '', diverged: false, plan: [], scratchPath: null,
    }
    // Ids sort the other way round from insertion, so a tie broken by id would list them wrongly.
    store.insertRun({ ...base, id: 'z-first', status: 'failed' })
    store.insertRun({ ...base, id: 'a-second', status: 'unknown' })
    for (const type of ['turn/started', 'turn/plan/updated', 'turn/completed']) store.appendEvent('a-second', `zz-${type}`.split('').reverse().join(''), stamp, type, {})
    expect(store.listRuns().map((item) => item.id)).toEqual(['a-second', 'z-first'])
    expect(store.listEvents('a-second').map((event) => event.type).filter((type) => type !== 'turn/started')).toEqual(['turn/plan/updated', 'turn/completed'])
    store.close()
  })
})
