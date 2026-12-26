import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appendFlowHistory, mergeWhat } from '../src/domain/task-history'
import { parseTask } from '../src/domain/task-parse'
import { createTask, loadWorkspace, setTaskStatus, updateTask } from '../src/domain/workspace'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function vault(): { vaultRoot: string; supportDirectory: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-history-'))
  roots.push(root)
  mkdirSync(join(root, 'vault'), { recursive: true })
  return { vaultRoot: join(root, 'vault'), supportDirectory: join(root, 'support') }
}

const input = { title: 'Write the plan', body: 'First draft.\n', area: 'work' as const, projectId: null, status: 'backlog' as const, priority: 'p2' as const, important: false, dueDate: null, inbox: true }
const at = (minute: number): Date => new Date(2026, 10, 16, 12, minute)

describe('a task remembers who made it and who changed it', () => {
  it('names the maker, then each author, and folds one author’s quick changes into a line', () => {
    const options = vault()
    const made = createTask({ ...options, actor: 'Me', now: at(0) }, input)
    expect(made.ok).toBe(true)
    let task = loadWorkspace(options).tasks[0]!
    expect(task.history).toEqual([{ stamp: '2026-11-16 12:00', who: 'Me', what: 'created' }])
    expect(task.body).toBe('First draft.\n')

    // An agent moves it; a different author always gets a line of their own.
    expect(setTaskStatus({ ...options, actor: 'Claude Code (Assistant)', now: at(5) }, task.id, 'in_progress').ok).toBe(true)
    task = loadWorkspace(options).tasks[0]!
    expect(task.history?.[1]).toEqual({ stamp: '2026-11-16 12:05', who: 'Claude Code (Assistant)', what: 'status: backlog → in_progress' })

    // The person edits twice within the half hour: one line, the later time, both changes.
    const first = updateTask({ ...options, actor: 'Me', now: at(10) }, { ...input, id: task.id, expected: task.revision, assigneeId: null, status: 'in_progress', priority: 'p1' })
    expect(first.ok).toBe(true)
    task = loadWorkspace(options).tasks[0]!
    const second = updateTask({ ...options, actor: 'Me', now: at(20) }, { ...input, id: task.id, expected: task.revision, assigneeId: null, status: 'review', priority: 'p0', body: 'Second draft.\n' })
    expect(second.ok).toBe(true)
    task = loadWorkspace(options).tasks[0]!
    expect(task.history).toHaveLength(3)
    expect(task.history?.[2]).toEqual({ stamp: '2026-11-16 12:20', who: 'Me', what: 'priority: p2 → p1 → p0; status: in_progress → review; text' })
    expect(task.body).toBe('Second draft.\n')

    // An hour later the same person gets a new line.
    const third = updateTask({ ...options, actor: 'Me', now: at(80) }, { ...input, id: task.id, expected: task.revision, assigneeId: null, status: 'done', priority: 'p0', body: 'Second draft.\n' })
    expect(third.ok).toBe(true)
    task = loadWorkspace(options).tasks[0]!
    expect(task.history?.[3]).toEqual({ stamp: '2026-11-16 13:20', who: 'Me', what: 'status: review → done' })
    // The file still parses whole and nothing but the flow block changed around the text.
    const bytes = readFileSync(join(options.vaultRoot, task.path))
    expect(parseTask(bytes, task.path).ok).toBe(true)
    expect(bytes.toString('utf8').endsWith('---\nSecond draft.\n')).toBe(true)
  })

  it('writes no line when nobody is named, and reads an author a hand-written file gives', () => {
    const options = vault()
    createTask(options, input)
    expect(loadWorkspace(options).tasks[0]!.history).toEqual([])
    mkdirSync(join(options.vaultRoot, 'Tasks'), { recursive: true })
    writeFileSync(join(options.vaultRoot, 'Tasks', 'by-hand.md'), '---\nflow:\n  schema: 1\n  kind: task\n  id: 33333333-3333-4333-8333-333333333333\n  title: By hand\n  status: backlog\n  created_by: Codex\n  history:\n    - "2026-11-16 09:00 · Codex · created"\n    - not a history line\n    - 7\n---\nText.\n')
    const task = loadWorkspace(options).tasks.find((item) => item.title === 'By hand')!
    expect(task.createdBy).toBe('Codex')
    expect(task.history).toEqual([{ stamp: '2026-11-16 09:00', who: 'Codex', what: 'created' }])
  })

  it('adds to a list in the middle of the block and leaves an unfamiliar shape alone', () => {
    const middle = Buffer.from('---\ntags: [a]\nflow:\n    kind: task\n    history:\n        - "2026-11-16 09:00 · Codex · created"\n    status: backlog\nother: 1\n---\nText.\n')
    const next = appendFlowHistory(middle, { stamp: '2026-11-16 10:00', who: 'Me', items: ['status: backlog → review'] }).toString('utf8')
    expect(next).toBe('---\ntags: [a]\nflow:\n    kind: task\n    history:\n        - "2026-11-16 09:00 · Codex · created"\n        - "2026-11-16 10:00 · Me · status: backlog → review"\n    status: backlog\nother: 1\n---\nText.\n')
    const none = Buffer.from('---\nflow:\n  kind: task\n  status: backlog\nother: 1\n---\nText.\n')
    expect(appendFlowHistory(none, { stamp: '2026-11-16 10:00', who: 'Me', items: ['created'] }).toString('utf8')).toBe('---\nflow:\n  kind: task\n  status: backlog\n  history:\n    - "2026-11-16 10:00 · Me · created"\nother: 1\n---\nText.\n')
    for (const odd of ['  history: [a, b]\n', '  history: text\n', '  history: []\n']) {
      const bytes = Buffer.from(`---\nflow:\n  kind: task\n${odd}---\nText.\n`)
      expect(appendFlowHistory(bytes, { stamp: '2026-11-16 10:00', who: 'Me', items: ['text'] }).equals(bytes)).toBe(true)
    }
    const crlf = Buffer.from('---\r\nflow:\r\n  kind: task\r\n---\r\nText.\r\n')
    expect(appendFlowHistory(crlf, { stamp: '2026-11-16 10:00', who: 'Me', items: ['created'] }).toString('utf8')).toBe('---\r\nflow:\r\n  kind: task\r\n  history:\r\n    - "2026-11-16 10:00 · Me · created"\r\n---\r\nText.\r\n')
  })

  it('keeps a bare word once and chains a field changed twice', () => {
    expect(mergeWhat('text; due: none → 2026-11-20', ['text', 'due: 2026-11-20 → 2026-11-21', 'title'])).toBe('text; due: none → 2026-11-20 → 2026-11-21; title')
  })
})
