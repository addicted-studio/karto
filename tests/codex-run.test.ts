import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { setProjectRight } from '../src/storage/project-rights'
import { createHelper, createProject, loadWorkspace, updateTask } from '../src/domain/workspace'
import { readVaultId } from '../src/domain/flow-store'
import { acceptProposal, readRunDetail, recoverAbandonedRuns, resetRunsForTests, startRun } from '../src/agents/run-loop'
import { answerRun, interruptRun, leaveRun, listRuns } from '../src/agents/run-loop'
import { buildActivity } from '../src/agents/activity'
import { openRunStore, runsDatabasePath } from '../src/runs/database'
import { eventKey } from '../src/agents/scratch'
import { isOpenRun } from '../src/shared/runs'
import { TASK_ID, writeVault } from './support/fixture-vault'
import type { RunRecord } from '../src/shared/runs'

const roots: string[] = []
const BRIEF = '# Brief\n\nStatus: draft\n'
const fakeScript = join(import.meta.dirname, 'support', 'fake-app-server.mjs')

function temp(): { root: string; vault: string; support: string; control: string; log: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-codex-run-'))
  roots.push(root)
  const vault = join(root, 'vault')
  writeVault(vault)
  mkdirSync(join(vault, 'notes'), { recursive: true })
  writeFileSync(join(vault, 'notes', 'brief.md'), BRIEF)
  return { root, vault, support: join(root, 'support'), control: join(root, 'control.json'), log: join(root, 'wire.json') }
}

function control(path: string, value: { loggedIn?: boolean; mode?: string }): void {
  writeFileSync(path, JSON.stringify({ loggedIn: value.loggedIn !== false, mode: value.mode ?? 'complete' }))
}

function envFor(paths: { control: string; log: string }): NodeJS.ProcessEnv {
  return {
    ...process.env,
    FLOW_CODEX_COMMAND: process.execPath,
    FLOW_CODEX_ARGS: JSON.stringify([fakeScript, paths.log]),
    FAKE_CONTROL: paths.control,
  }
}

function helper(vault: string, support: string, connection: 'codex' | 'claude' = 'codex'): string {
  const created = createHelper({ vaultRoot: vault, supportDirectory: support }, {
    name: 'Ada',
    role: 'Editor',
    connection,
    projectIds: [],
    workingFolder: null,
    instructions: 'Edit the attached note.',
    model: null,
    parallelLimit: 1,
    autoPickup: false,
    grok: null,
  })
  if (!created.ok || !created.createdHelperId) throw new Error(created.message ?? 'helper')
  return created.createdHelperId
}

async function settle(vault: string, support: string, runId: string): Promise<RunRecord> {
  const started = Date.now()
  while (Date.now() - started < 8_000) {
    const run = listRuns(vault, support).find((item) => item.id === runId)
    if (run && !isOpenRun(run.status)) return run
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`run ${runId} stayed open: ${listRuns(vault, support).map((run) => run.status).join(',')}`)
}

async function until(vault: string, support: string, runId: string, status: RunRecord['status']): Promise<RunRecord> {
  const started = Date.now()
  while (Date.now() - started < 8_000) {
    const run = listRuns(vault, support).find((item) => item.id === runId)
    if (run?.status === status) return run
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`run ${runId} never became ${status}`)
}

afterEach(() => {
  resetRunsForTests()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('codex run loop', () => {
  it('does not start a thread when Codex is signed out', async () => {
    const paths = temp()
    control(paths.control, { loggedIn: false })
    const helperId = helper(paths.vault, paths.support)
    const before = readFileSync(join(paths.vault, 'Tasks', 'research-market.md'), 'utf8')
    const started = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: ['notes/brief.md'] })
    expect(started.ok).toBe(false)
    expect(started.code).toBe('not_logged_in')
    const run = listRuns(paths.vault, paths.support)[0]
    expect(run?.status).toBe('failed')
    expect(run?.errorCode).toBe('not_logged_in')
    const wire = JSON.parse(readFileSync(paths.log, 'utf8')) as Array<{ method: string }>
    expect(wire.map((item) => item.method)).toEqual(['initialize', 'initialized', 'account/read'])
    expect(readFileSync(join(paths.vault, 'Tasks', 'research-market.md'), 'utf8')).toBe(before)
    expect(loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)?.status).toBe('backlog')
    const activity = buildActivity({
      helpers: loadWorkspace(deps(paths)).helpers,
      runs: listRuns(paths.vault, paths.support),
      taskTitles: new Map(),
    })
    expect(activity.cards[0]?.tone).toBe('idle')
    expect(activity.cards[0]?.label).not.toBe('Unknown')
  })

  it('keeps the note unchanged until the review diff is accepted, in a project that asks', async () => {
    const paths = temp()
    // Its notes are in a project that asks for review.
    const asking = createProject(deps(paths), { name: 'Notes' })
    setProjectRight(paths.support, readVaultId(paths.vault)!, asking.createdProjectId!, 'suggest')
    control(paths.control, { mode: 'review' })
    const helperId = helper(paths.vault, paths.support)
    const started = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: ['notes/brief.md'] })
    expect(started.ok).toBe(true)
    const run = await settle(paths.vault, paths.support, started.runId!)
    expect(run.status).toBe('succeeded')
    expect(readFileSync(join(paths.vault, 'notes', 'brief.md'), 'utf8')).toBe(BRIEF)
    expect(loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)?.status).toBe('review')
    const detail = readRunDetail(paths.vault, paths.support, run.id)
    const proposal = detail?.proposals.find((item) => item.path === 'notes/brief.md')
    expect(proposal?.applicable).toBe(true)
    expect(proposal?.status).toBe('pending')
    const wire = JSON.parse(readFileSync(paths.log, 'utf8')) as Array<{ method: string; params: { sandbox?: string; cwd?: string; sandboxPolicy?: { type?: string; writableRoots?: string[] }; approvalPolicy?: string }; valid: boolean }>
    const thread = wire.find((item) => item.method === 'thread/start')
    const turn = wire.find((item) => item.method === 'turn/start')
    expect(thread?.valid).toBe(true)
    expect(turn?.valid).toBe(true)
    expect(thread?.params.sandbox).toBe('workspace-write')
    expect(thread?.params.approvalPolicy).toBe('on-request')
    expect(thread?.params.cwd).toContain(`${join('scratch', run.id)}`)
    expect(thread?.params.cwd?.startsWith(paths.vault)).toBe(false)
    expect(turn?.params.sandboxPolicy?.type).toBe('workspaceWrite')
    expect(turn?.params.sandboxPolicy?.writableRoots).toEqual([thread?.params.cwd])
    const accepted = acceptProposal(deps(paths), proposal!.id)
    expect(accepted.ok).toBe(true)
    expect(readFileSync(join(paths.vault, 'notes', 'brief.md'), 'utf8')).toBe('# Brief\n\nStatus: ready\n')
    expect(loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)?.status).toBe('review')
  })

  it('leaves a changed file alone when the suggestion no longer matches', async () => {
    const paths = temp()
    // Its notes are in a project that asks for review.
    const asking = createProject(deps(paths), { name: 'Notes' })
    setProjectRight(paths.support, readVaultId(paths.vault)!, asking.createdProjectId!, 'suggest')
    control(paths.control, { mode: 'review' })
    const helperId = helper(paths.vault, paths.support)
    const started = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: ['notes/brief.md'] })
    const run = await settle(paths.vault, paths.support, started.runId!)
    const proposal = readRunDetail(paths.vault, paths.support, run.id)?.proposals[0]
    const edited = '# Brief\n\nStatus: draft\n\nUser edit.\n'
    writeFileSync(join(paths.vault, 'notes', 'brief.md'), edited)
    const accepted = acceptProposal(deps(paths), proposal!.id)
    expect(accepted.ok).toBe(false)
    expect(accepted.code).toBe('conflict')
    expect(readFileSync(join(paths.vault, 'notes', 'brief.md'), 'utf8')).toBe(edited)
    expect(readRunDetail(paths.vault, paths.support, run.id)?.proposals[0]?.status).toBe('pending')
  })

  it('does not treat a declined approval, a stop, a start error, or a crash as success', async () => {
    const paths = temp()
    const helperId = helper(paths.vault, paths.support)
    control(paths.control, { mode: 'approval' })
    const approval = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: ['notes/brief.md'] })
    expect(approval.ok).toBe(true)
    await until(paths.vault, paths.support, approval.runId!, 'awaiting_input')
    const pending = readRunDetail(paths.vault, paths.support, approval.runId!)?.pending
    expect(pending?.kind).toBe('approval')
    const declined = await answerRun(deps(paths), { runId: approval.runId!, requestId: pending!.requestId, decision: 'decline' })
    expect(declined.ok).toBe(true)
    const declinedRun = await settle(paths.vault, paths.support, approval.runId!)
    expect(declinedRun.status).toBe('interrupted')
    expect(loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)?.status).not.toBe('done')
    expect(readFileSync(join(paths.vault, 'notes', 'brief.md'), 'utf8')).toBe(BRIEF)

    control(paths.control, { mode: 'hold' })
    const held = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: [] })
    expect(held.ok).toBe(true)
    const duplicate = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: [] })
    expect(duplicate.ok).toBe(false)
    expect(duplicate.code).toBe('busy')
    expect(listRuns(paths.vault, paths.support).filter((run) => isOpenRun(run.status))).toHaveLength(1)
    await interruptRun(deps(paths), held.runId!)
    const stopped = await settle(paths.vault, paths.support, held.runId!)
    expect(stopped.status).toBe('interrupted')
    expect(loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)?.status).not.toBe('done')

    control(paths.control, { mode: 'start-error' })
    const statusBefore = loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)?.status
    const refused = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: [] })
    expect(refused.ok).toBe(false)
    const refusedRun = listRuns(paths.vault, paths.support).find((run) => run.id === refused.runId)
    expect(refusedRun?.status).toBe('failed')
    expect(refusedRun?.threadId).toBeNull()
    expect(loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)?.status).toBe(statusBefore)

    control(paths.control, { mode: 'crash' })
    const crashed = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: [] })
    expect(crashed.ok).toBe(true)
    const crashedRun = await settle(paths.vault, paths.support, crashed.runId!)
    expect(crashedRun.status).toBe('failed')
    expect(loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)?.status).not.toBe('done')
  })

  it('answers a question, shows a nested helper only from the item, and does not overwrite a newer task', async () => {
    const paths = temp()
    const helperId = helper(paths.vault, paths.support)
    control(paths.control, { mode: 'question' })
    const asked = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: ['notes/brief.md'] })
    await until(paths.vault, paths.support, asked.runId!, 'awaiting_input')
    const pending = readRunDetail(paths.vault, paths.support, asked.runId!)?.pending
    expect(pending?.kind).toBe('question')
    await answerRun(deps(paths), { runId: asked.runId!, requestId: pending!.requestId, decision: 'accept', answers: { q1: 'Yes' } })
    const answered = await settle(paths.vault, paths.support, asked.runId!)
    expect(answered.status).toBe('succeeded')
    expect(readRunDetail(paths.vault, paths.support, answered.id)?.subagents).toEqual([])

    control(paths.control, { mode: 'subagent' })
    const nested = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: [] })
    const nestedRun = await settle(paths.vault, paths.support, nested.runId!)
    expect(readRunDetail(paths.vault, paths.support, nestedRun.id)?.subagents.map((item) => item.name)).toEqual(['spawnAgent'])
    const observed = loadWorkspace(deps(paths)).helpers[0]?.observed
    expect(observed?.subagentTree).toBe(true)
    expect(observed?.resume).toBe(false)

    control(paths.control, { mode: 'release' })
    const paused = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: [] })
    await until(paths.vault, paths.support, paused.runId!, 'running')
    const current = loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)!
    const edited = updateTask(deps(paths), {
      id: current.id,
      title: current.title,
      body: `${current.body}\nA newer sentence.\n`,
      area: current.area ?? 'work',
      projectId: current.projectId,
      status: current.status,
      priority: current.priority,
      dueDate: current.dueDate,
      inbox: current.inbox,
      assigneeId: current.assigneeId,
      expected: current.revision,
    })
    expect(edited.ok).toBe(true)
    control(paths.control, { mode: 'complete' })
    const finished = await settle(paths.vault, paths.support, paused.runId!)
    expect(finished.status).toBe('succeeded')
    expect(finished.diverged).toBe(true)
    expect(loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)?.body).toContain('A newer sentence.')
    expect(loadWorkspace(deps(paths)).tasks.find((task) => task.id === TASK_ID)?.status).toBe(current.status)
  })

  it('keeps a question lost to a restart in front of the person', () => {
    const paths = temp()
    const helperId = helper(paths.vault, paths.support)
    const vaultId = readVaultId(paths.vault)!
    const store = openRunStore(runsDatabasePath(paths.support, vaultId))
    const stamp = '2026-11-01T00:00:00.000Z'
    store.insertRun({
      id: 'run-asking', vaultId, taskId: TASK_ID, helperId, adapter: 'codex', status: 'awaiting_input', threadId: 'thr', turnId: 'turn',
      createdAt: stamp, updatedAt: stamp, startedAt: stamp, finishedAt: null, instructions: '', contextPaths: [], prompt: '', summary: '',
      errorCode: null, errorMessage: null, taskRevision: { mtimeNs: '1', size: 1, sha256: 'abc' }, taskTitle: 'Research market opportunities',
      taskBody: '', diverged: false, plan: [], scratchPath: null,
    })
    store.close()
    resetRunsForTests()
    recoverAbandonedRuns(paths.vault, paths.support)
    const recovered = listRuns(paths.vault, paths.support)[0]
    expect(recovered?.status).toBe('unknown')
    expect(recovered?.errorCode).toBe('stopped_waiting')
    const activity = buildActivity({ helpers: loadWorkspace(deps(paths)).helpers, runs: listRuns(paths.vault, paths.support), taskTitles: new Map() })
    expect(activity.waiting).toHaveLength(0)
    expect(activity.attention).toHaveLength(1)
    expect(activity.attention[0]?.kind).toBe('stopped_waiting')
    expect(activity.attention[0]?.taskTitle).toBe('Research market opportunities')
    expect(activity.attention[0]?.message).toContain('waited for your answer')
    // Leaving it is how the person clears the row.
    expect(leaveRun(deps(paths), recovered!.id).ok).toBe(true)
    expect(buildActivity({ helpers: [], runs: listRuns(paths.vault, paths.support), taskTitles: new Map() }).attention).toHaveLength(0)
  })

  it('marks a lost run unknown, which is not idle, and does not start it again', () => {
    const paths = temp()
    const helperId = helper(paths.vault, paths.support)
    const vaultId = readVaultId(paths.vault)!
    const store = openRunStore(runsDatabasePath(paths.support, vaultId))
    const run: RunRecord = {
      id: 'run-open',
      vaultId,
      taskId: TASK_ID,
      helperId,
      adapter: 'codex',
      status: 'running',
      threadId: 'thr_old',
      turnId: 'turn_old',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      startedAt: '2026-11-01T00:00:00.000Z',
      finishedAt: null,
      instructions: '',
      contextPaths: [],
      prompt: '',
      summary: '',
      errorCode: null,
      errorMessage: null,
      taskRevision: { mtimeNs: '1', size: 1, sha256: 'abc' },
      taskTitle: 'Research market opportunities',
      taskBody: '',
      diverged: false,
      plan: [],
      scratchPath: null,
    }
    store.insertRun(run)
    expect(store.appendEvent(run.id, eventKey('turn/started', { turnId: 'turn_old' }), run.createdAt, 'turn/started', { turnId: 'turn_old' })).toBe(true)
    expect(store.appendEvent(run.id, eventKey('turn/started', { turnId: 'turn_old' }), run.createdAt, 'turn/started', { turnId: 'turn_old' })).toBe(false)
    store.close()
    resetRunsForTests()
    recoverAbandonedRuns(paths.vault, paths.support)
    const recovered = listRuns(paths.vault, paths.support)[0]
    expect(recovered?.status).toBe('unknown')
    const activity = buildActivity({
      helpers: loadWorkspace(deps(paths)).helpers,
      runs: listRuns(paths.vault, paths.support),
      taskTitles: new Map([[TASK_ID, 'Research market opportunities']]),
    })
    expect(activity.cards[0]?.tone).toBe('unknown')
    expect(activity.cards[0]?.label).toBe('Unknown')
    const blocked = startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: [] })
    return blocked.then((result) => {
      expect(result.ok).toBe(false)
      expect(result.code).toBe('busy')
      expect(leaveRun(deps(paths), recovered!.id).ok).toBe(true)
      expect(listRuns(paths.vault, paths.support)[0]?.status).toBe('interrupted')
      expect(listRuns(paths.vault, paths.support)[0]?.errorMessage).toContain('did not start it again')
    })
  })

  it('refuses a Claude helper without an API key and stores nothing', async () => {
    const paths = temp()
    const helperId = helper(paths.vault, paths.support, 'claude')
    const started = await startRun(deps(paths), { taskId: TASK_ID, helperId, contextPaths: [] })
    expect(started.ok).toBe(false)
    expect(started.code).toBe('no_api_key')
    expect(started.message).toContain('API key')
    expect(listRuns(paths.vault, paths.support)).toEqual([])
  })
})

function deps(paths: { vault: string; support: string; control: string; log: string }) {
  return { vaultRoot: paths.vault, supportDirectory: paths.support, env: envFor(paths), timeoutMs: 8_000 }
}
