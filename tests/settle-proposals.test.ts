import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isTaskFile, taskProjectId } from '../src/domain/agent-writes'
import { ensureVault, readVaultId } from '../src/domain/flow-store'
import { readFileRevision } from '../src/domain/revision'
import { settleProposals } from '../src/agents/run-review'
import { openRunStore, runsDatabasePath } from '../src/runs/database'
import { historyStamp, historyWhat, historyWho } from '../src/shared/history-words'
import type { ProposalRecord } from '../src/shared/runs'
import { writeVault } from './support/fixture-vault'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temp(): { vault: string; support: string } {
  const root = mkdtempSync(join(tmpdir(), 'karto-settle-'))
  roots.push(root)
  const vault = join(root, 'vault')
  writeVault(vault)
  const support = join(root, 'support')
  ensureVault(vault, support)
  return { vault, support }
}

function insert(paths: { vault: string; support: string }, draft: Partial<ProposalRecord> & Pick<ProposalRecord, 'id' | 'path' | 'kind' | 'afterText'>): void {
  const store = openRunStore(runsDatabasePath(paths.support, readVaultId(paths.vault)!))
  try {
    store.insertProposal({
      runId: 'mcp:test', baseHash: '', baseRevision: null, beforeText: '', diff: '', reason: 'Ada via Claude Code: test', applicable: true,
      status: 'pending', createdAt: '2026-12-01T00:00:00.000Z', decidedAt: null, conflictMessage: null, ...draft,
    })
  } finally {
    store.close()
  }
}

function statuses(paths: { vault: string; support: string }): Record<string, string> {
  const store = openRunStore(runsDatabasePath(paths.support, readVaultId(paths.vault)!))
  try {
    return Object.fromEntries(store.listProposals().map((item) => [item.id, item.status]))
  } finally {
    store.close()
  }
}

describe('old suggestions leave Home', () => {
  it('writes a task an agent proposed, closes one already in the file and a stale note, keeps AGENTS.md', () => {
    const paths = temp()
    const task = '---\nkarto:\n  schema: 1\n  kind: task\n  id: "11111111-1111-4111-8111-111111111111"\n  title: "New from agent"\n  project_id: null\n  status: backlog\n---\nBody\n'
    insert(paths, { id: 'task', path: 'Tasks/new-from-agent.md', kind: 'add', afterText: task })
    writeFileSync(join(paths.vault, 'Notes-same.md'), 'same\n')
    insert(paths, { id: 'same', path: 'Notes-same.md', kind: 'update', afterText: 'same\n' })
    writeFileSync(join(paths.vault, 'Daily.md'), 'now\n')
    const old = readFileRevision(join(paths.vault, 'Daily.md'))!
    writeFileSync(join(paths.vault, 'Daily.md'), 'changed since\n')
    insert(paths, { id: 'stale', path: 'Daily.md', kind: 'update', afterText: 'agent\n', baseRevision: old.revision, createdAt: '2026-11-20T00:00:00.000Z' })
    insert(paths, { id: 'steer', path: 'AGENTS.md', kind: 'add', afterText: 'rules\n', createdAt: '2026-11-01T00:00:00.000Z' })
    const result = settleProposals({ vaultRoot: paths.vault, supportDirectory: paths.support }, new Date('2026-12-10T00:00:00Z'))
    expect(result.written).toBe(1)
    expect(readFileSync(join(paths.vault, 'Tasks', 'new-from-agent.md'), 'utf8')).toBe(task)
    expect(statuses(paths)).toMatchObject({ task: 'accepted', same: 'accepted', stale: 'rejected', steer: 'pending' })
    expect(readFileSync(join(paths.vault, 'Daily.md'), 'utf8')).toBe('changed since\n')
    expect(existsSync(join(paths.vault, 'AGENTS.md'))).toBe(false)
  })

  it('leaves a fresh conflict for a few days', () => {
    const paths = temp()
    writeFileSync(join(paths.vault, 'Fresh.md'), 'a\n')
    const old = readFileRevision(join(paths.vault, 'Fresh.md'))!
    writeFileSync(join(paths.vault, 'Fresh.md'), 'b\n')
    insert(paths, { id: 'fresh', path: 'Fresh.md', kind: 'update', afterText: 'c\n', baseRevision: old.revision, createdAt: '2026-12-09T00:00:00.000Z' })
    settleProposals({ vaultRoot: paths.vault, supportDirectory: paths.support }, new Date('2026-12-10T00:00:00Z'))
    expect(statuses(paths).fresh).toBe('pending')
  })
})

describe('task files and history words', () => {
  it('knows a task file and its project', () => {
    expect(isTaskFile('Tasks/a.md')).toBe(true)
    expect(isTaskFile('Tasks/sub/a.md')).toBe(false)
    expect(isTaskFile('Notes/a.md')).toBe(false)
    expect(taskProjectId('  project_id: "abc-1"\n')).toBe('abc-1')
    expect(taskProjectId('  project_id: null\n')).toBeNull()
  })

  it('reads a history line as words', () => {
    expect(historyWho('Outside Flow')).toBe('Outside Karto')
    expect(historyWhat('status: in_progress → review; text')).toBe('Moved to Review, edited the description')
    expect(historyWhat('created')).toBe('Created')
    expect(historyWhat('agent: none → Ada; due: none → 2026-12-12')).toBe('Given to Ada, due 2026-12-12')
    expect(historyStamp('2026-11-19 09:42', new Date('2026-12-10T00:00:00Z'))).toBe('19 Nov 09:42')
    expect(historyStamp('2025-11-19 09:42', new Date('2026-12-10T00:00:00Z'))).toBe('19 Nov 2025 09:42')
  })
})

describe('a file touched without a change', () => {
  it('still takes the suggestion', async () => {
    const paths = temp()
    writeFileSync(join(paths.vault, 'Tasks', 'touched.md'), 'before\n')
    const base = readFileRevision(join(paths.vault, 'Tasks', 'touched.md'))!
    await new Promise((resolve) => setTimeout(resolve, 20))
    const { utimesSync } = await import('node:fs')
    utimesSync(join(paths.vault, 'Tasks', 'touched.md'), new Date(), new Date(Date.now() + 5_000))
    insert(paths, { id: 'touched', path: 'Tasks/touched.md', kind: 'update', afterText: 'after\n', baseRevision: base.revision })
    settleProposals({ vaultRoot: paths.vault, supportDirectory: paths.support }, new Date('2026-12-10T00:00:00Z'))
    expect(statuses(paths).touched).toBe('accepted')
    expect(readFileSync(join(paths.vault, 'Tasks', 'touched.md'), 'utf8')).toBe('after\n')
  })
})

describe('a suggestion that meets a changed file', () => {
  it('leaves no kept-aside edit on the board, clears old ones, and shows one per file', async () => {
    const { readConflicts, readAllConflicts, writeConflict } = await import('../src/domain/flow-store')
    const paths = temp()
    writeFileSync(join(paths.vault, 'Daily.md'), 'now\n')
    const old = readFileRevision(join(paths.vault, 'Daily.md'))!
    writeFileSync(join(paths.vault, 'Daily.md'), 'changed since\n')
    insert(paths, { id: 'moved', path: 'Daily.md', kind: 'update', afterText: 'agent\n', baseRevision: old.revision, createdAt: new Date().toISOString() })
    const record = (id: string, body: string) => ({ id, path: 'Daily.md', taskId: null, at: `2026-12-0${id.length}T00:00:00.000Z`, message: 'm', disk: 'x', attemptedTitle: 'Daily', attemptedBody: body })
    writeConflict(paths.support, paths.vault, record('a.json', 'agent\n'))
    writeConflict(paths.support, paths.vault, record('bb.json', 'mine 1\n'))
    writeConflict(paths.support, paths.vault, record('ccc.json', 'mine 2\n'))
    settleProposals({ vaultRoot: paths.vault, supportDirectory: paths.support })
    expect(statuses(paths).moved).toBe('pending')
    expect(readAllConflicts(paths.support, paths.vault).map((item) => item.id).sort()).toEqual(['bb.json', 'ccc.json'])
    expect(readConflicts(paths.support, paths.vault).map((item) => item.id)).toEqual(['ccc.json'])
    writeFileSync(join(paths.vault, 'Daily.md'), 'mine 2\n')
    expect(readConflicts(paths.support, paths.vault)).toEqual([])
  })
})
