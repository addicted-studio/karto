import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readHelpers } from '../src/domain/helpers'
import { loadWorkspace, createHelper, deleteHelper, updateHelper, updateTask } from '../src/domain/workspace'
import { openRunStore, runsDatabasePath } from '../src/runs/database'
import { readVaultId } from '../src/domain/flow-store'
import { rebuildVaultIndex } from '../src/indexer/vault-index'
import { TASK_ID, writeVault } from './support/fixture-vault'
import type { RunRecord } from '../src/shared/runs'

const roots: string[] = []

function temp(): { vault: string; support: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-helpers-'))
  roots.push(root)
  return { vault: join(root, 'vault'), support: join(root, 'support') }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('helpers', () => {
  it('saves a named helper without adding it to the automatic vault trio', () => {
    const { vault, support } = temp()
    writeVault(vault)
    const options = { vaultRoot: vault, supportDirectory: support }
    expect(readdirSync(vault).includes('.karto')).toBe(false)
    const created = createHelper(options, {
      name: 'Ada',
      role: 'Editor',
      connection: 'codex',
      projectIds: [],
      workingFolder: null,
      instructions: 'Keep the wording short.',
      model: null,
      parallelLimit: 1,
      autoPickup: false,
      grok: null,
    })
    expect(created.ok).toBe(true)
    expect(created.createdHelperId).toBeTruthy()
    const names = readdirSync(join(vault, '.karto')).sort()
    expect(names).toEqual(['boards.json', 'helpers.json', 'projects.json', 'vault.json'])
    const file = JSON.parse(readFileSync(join(vault, '.karto', 'helpers.json'), 'utf8')) as { schema: number; helpers: Array<{ name: string }> }
    expect(file.schema).toBe(1)
    expect(file.helpers.map((helper) => helper.name)).toEqual(['Ada'])
    expect(JSON.stringify(file)).not.toMatch(/sk-|apiKey|token/i)
  })

  it('keeps the helper id when the name changes and keeps history when the helper is removed', () => {
    const { vault, support } = temp()
    writeVault(vault)
    const options = { vaultRoot: vault, supportDirectory: support }
    const created = createHelper(options, {
      name: 'Ada',
      role: '',
      connection: 'codex',
      projectIds: [],
      workingFolder: null,
      instructions: '',
      model: null,
      parallelLimit: 1,
      autoPickup: false,
      grok: null,
    })
    const id = created.createdHelperId as string
    const before = loadWorkspace(options)
    const task = before.tasks.find((item) => item.id === TASK_ID)
    expect(task).toBeTruthy()
    const assigned = updateTask(options, {
      id: task!.id,
      title: task!.title,
      body: task!.body,
      area: task!.area ?? 'work',
      projectId: task!.projectId,
      status: task!.status,
      priority: task!.priority,
      dueDate: task!.dueDate,
      inbox: task!.inbox,
      assigneeId: id,
      expected: task!.revision,
    })
    expect(assigned.ok).toBe(true)
    const renamed = updateHelper(options, id, {
      name: 'Ada Lane',
      role: 'Editor',
      connection: 'codex',
      projectIds: [],
      workingFolder: null,
      instructions: '',
      model: null,
      parallelLimit: 1,
      autoPickup: false,
      grok: null,
    })
    expect(renamed.ok).toBe(true)
    expect(renamed.workspace?.tasks.find((item) => item.id === TASK_ID)?.assigneeId).toBe(id)
    expect(renamed.workspace?.helpers.find((helper) => helper.id === id)?.name).toBe('Ada Lane')
    const vaultId = readVaultId(vault)
    expect(vaultId).toBeTruthy()
    const store = openRunStore(runsDatabasePath(support, vaultId!))
    const run = sampleRun(vaultId!, TASK_ID, id)
    store.insertRun(run)
    store.close()
    const removed = deleteHelper(options, id)
    expect(removed.ok).toBe(true)
    expect(removed.workspace?.helpers).toEqual([])
    expect(removed.workspace?.tasks.find((item) => item.id === TASK_ID)?.assigneeId).toBe(id)
    const again = openRunStore(runsDatabasePath(support, vaultId!))
    expect(again.getRun(run.id)?.helperId).toBe(id)
    again.close()
    const indexPath = join(support, 'indexes', 'hash', 'index.sqlite')
    rebuildVaultIndex(indexPath, vault)
    const afterIndex = openRunStore(runsDatabasePath(support, vaultId!))
    expect(afterIndex.getRun(run.id)?.status).toBe('running')
    afterIndex.close()
  })

  it('refuses an assignee that is not a saved helper and does not replace a broken helpers file', () => {
    const { vault, support } = temp()
    writeVault(vault)
    const options = { vaultRoot: vault, supportDirectory: support }
    const workspace = loadWorkspace(options)
    const task = workspace.tasks.find((item) => item.id === TASK_ID)!
    const refused = updateTask(options, {
      id: task.id,
      title: task.title,
      body: task.body,
      area: 'work',
      projectId: task.projectId,
      status: task.status,
      priority: task.priority,
      dueDate: task.dueDate,
      inbox: task.inbox,
      assigneeId: 'missing-helper',
      expected: task.revision,
    })
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('missing_helper')
    mkdirSync(join(vault, '.karto'), { recursive: true })
    const broken = join(vault, '.karto', 'helpers.json')
    writeFileSync(broken, '{')
    const loaded = loadWorkspace(options)
    expect(loaded.flowError).toContain('not valid JSON')
    expect(readFileSync(broken, 'utf8')).toBe('{')
    expect(readHelpers(vault).helpers).toEqual([])
    const claude = createHelper(options, {
      name: 'Skipped',
      role: '',
      connection: 'claude',
      projectIds: [],
      workingFolder: null,
      instructions: '',
      model: null,
      parallelLimit: 1,
      autoPickup: false,
      grok: null,
    })
    expect(claude.ok).toBe(false)
  })
})

function sampleRun(vaultId: string, taskId: string, helperId: string): RunRecord {
  return {
    id: 'run-kept',
    vaultId,
    taskId,
    helperId,
    adapter: 'codex',
    status: 'running',
    threadId: null,
    turnId: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    startedAt: null,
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
}
