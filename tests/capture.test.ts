import { describe, expect, it } from 'vitest'
import { captureNotePath, captureNoteText, captureOptions, captureTrigger, parseCapture, readDue, todayTasks } from '../src/domain/capture'
import type { TaskRecord } from '../src/shared/tasks'

const NOW = new Date(2026, 10, 7, 9, 5)

function task(partial: Partial<TaskRecord> & Pick<TaskRecord, 'id'>): TaskRecord {
  return {
    path: `Tasks/${partial.id}.md`, title: partial.id, area: 'work', projectId: null, parentId: null, status: 'backlog', assigneeId: null,
    priority: 'p2', important: false, dueDate: null, inbox: false, createdAt: null, updatedAt: null, completedAt: null, ...partial,
  }
}

describe('quick capture', () => {
  it('reads a line as a note, or as a task with a bang', () => {
    expect(parseCapture('Call the bank about the card')).toEqual({ kind: 'note', text: 'Call the bank about the card' })
    expect(parseCapture('!Call the bank')).toEqual({ kind: 'task', title: 'Call the bank', priority: 'p2', important: false, projectId: null, assigneeId: null, area: null, dueDate: null })
    expect(parseCapture('!! Pay the rent')).toEqual({ kind: 'task', title: 'Pay the rent', priority: 'p2', important: true, projectId: null, assigneeId: null, area: null, dueDate: null })
    expect(parseCapture('!0 Server is down')).toEqual({ kind: 'task', title: 'Server is down', priority: 'p0', important: false, projectId: null, assigneeId: null, area: null, dueDate: null })
    expect(parseCapture('!!1 Visa papers')).toEqual({ kind: 'task', title: 'Visa papers', priority: 'p1', important: true, projectId: null, assigneeId: null, area: null, dueDate: null })
    expect(parseCapture('task: write the brief')).toMatchObject({ kind: 'task', title: 'write the brief' })
    expect(parseCapture('Задача: позвонить Ане')).toMatchObject({ kind: 'task', title: 'позвонить Ане' })
    expect(parseCapture('!Two lines\nsecond')).toMatchObject({ kind: 'task', title: 'Two lines' })
    expect(parseCapture('   ')).toBeNull()
    expect(parseCapture('!')).toBeNull()
  })

  it('reads where a task goes: project, agent, area and due date', () => {
    const names = { projects: [{ id: 'p-deep', name: 'Deep Line' }, { id: 'p-deep2', name: 'Deep' }, { id: 'p-comet', name: 'Comet' }], helpers: [{ id: 'h-codex', name: 'Codex' }] }
    const thursday = new Date(2026, 10, 19, 10, 0)
    expect(parseCapture('!Позвонить в банк #Comet @Codex', names, thursday)).toEqual({ kind: 'task', title: 'Позвонить в банк', priority: 'p2', important: false, projectId: 'p-comet', assigneeId: 'h-codex', area: null, dueDate: null })
    // The longest project name wins, case does not matter, and a mark alone makes the line a task.
    expect(parseCapture('Fix the logo #deep line /personal', names, thursday)).toMatchObject({ kind: 'task', title: 'Fix the logo', projectId: 'p-deep', area: 'personal' })
    expect(parseCapture('!Renew the domain /due friday', names, thursday)).toMatchObject({ title: 'Renew the domain', dueDate: '2026-11-20' })
    expect(parseCapture('!Счёт /до завтра #Comet', names, thursday)).toMatchObject({ title: 'Счёт', dueDate: '2026-11-20', projectId: 'p-comet' })
    // A mark inside a word, an unknown project or a hashtag in a note stay as text.
    expect(parseCapture('Learn C# basics', names, thursday)).toEqual({ kind: 'note', text: 'Learn C# basics' })
    expect(parseCapture('Idea #someday', names, thursday)).toEqual({ kind: 'note', text: 'Idea #someday' })
    expect(parseCapture('!Mail anna@client.com #Nope', names, thursday)).toMatchObject({ title: 'Mail anna@client.com #Nope', projectId: null })
    expect(parseCapture('#Comet', names, thursday)).toBeNull()
  })

  it('reads a due date said in words', () => {
    const thursday = new Date(2026, 10, 19, 10, 0)
    expect(readDue('today', thursday)).toEqual({ date: '2026-11-19', length: 5 })
    expect(readDue('завтра утром', thursday)).toEqual({ date: '2026-11-20', length: 6 })
    expect(readDue('thursday', thursday)?.date).toBe('2026-11-26')
    expect(readDue('в понедельник', thursday)?.date).toBe('2026-11-23')
    expect(readDue('через 3 дня', thursday)?.date).toBe('2026-11-22')
    expect(readDue('in 2 weeks', thursday)?.date).toBe('2026-12-03')
    expect(readDue('25 nov', thursday)?.date).toBe('2026-11-25')
    expect(readDue('5 ноября', thursday)?.date).toBe('2027-11-05')
    expect(readDue('31.12', thursday)?.date).toBe('2026-12-31')
    expect(readDue('2027-02-30', thursday)).toBeNull()
    expect(readDue('monthly report', thursday)).toBeNull()
  })

  it('offers projects, agents and commands for the mark before the caret', () => {
    const names = { projects: [{ id: 'a', name: 'Acacia' }, { id: 'c', name: 'Comet' }, { id: 'd', name: 'Cadnce' }], helpers: [{ id: 'h', name: 'Codex' }] }
    expect(captureTrigger('!Call the bank #co')).toEqual({ mark: '#', query: 'co', start: 15 })
    expect(captureTrigger('mail anna@cl')).toBeNull()
    expect(captureTrigger('!Done #Comet ')).toBeNull()
    expect(captureOptions({ mark: '#', query: 'c', start: 0 }, names).map((option) => option.label)).toEqual(['Comet', 'Cadnce', 'Acacia'])
    expect(captureOptions({ mark: '@', query: '', start: 0 }, names)[0]).toMatchObject({ label: 'Codex', insert: '@Codex ' })
    expect(captureOptions({ mark: '/', query: 'pe', start: 0 }, names).map((option) => option.id)).toEqual(['personal'])
  })

  it('names the note by the moment and the first words, and stamps the text', () => {
    expect(captureNotePath('Call the bank about the card: tomorrow? Maybe/later #idea', NOW)).toBe('inbox/2026-11-07 09-05 Call the bank about the card.md')
    expect(captureNotePath('# A heading first\nmore', NOW)).toBe('inbox/2026-11-07 09-05 A heading first.md')
    expect(captureNotePath('   ', NOW)).toBe('inbox/2026-11-07 09-05.md')
    expect(captureNoteText('Call the bank', NOW)).toBe('---\ntype: inbox\ndate: 2026-11-07\n---\n\nCall the bank\n')
  })

  it("builds the day's list: overdue, due today, in progress, important, each task once", () => {
    const tasks = [
      task({ id: 'done', status: 'done', dueDate: '2026-11-07' }),
      task({ id: 'inbox', inbox: true, important: true }),
      task({ id: 'late-b', dueDate: '2026-11-05', priority: 'p1' }),
      task({ id: 'late-a', dueDate: '2026-11-01', priority: 'p3' }),
      task({ id: 'today', dueDate: '2026-11-07' }),
      task({ id: 'working', status: 'in_progress', important: true }),
      task({ id: 'star', important: true, priority: 'p0' }),
      task({ id: 'plain' }),
      task({ id: 'future', dueDate: '2026-12-01' }),
    ]
    const list = todayTasks(tasks, NOW)
    expect(list.map((item) => `${item.task.id}:${item.reason}`)).toEqual(['late-a:overdue', 'late-b:overdue', 'today:due', 'working:in_progress', 'star:important'])
  })
})

describe('reminders', () => {
  it('fires each reminder once a day inside its window, only when switched on', async () => {
    const { reminderDue } = await import('../src/domain/capture')
    const on = { morning: true, afternoon: true }
    expect(reminderDue(new Date(2026, 10, 7, 8, 59), on, {})).toBeNull()
    expect(reminderDue(new Date(2026, 10, 7, 9, 0), on, {})).toBe('morning')
    expect(reminderDue(new Date(2026, 10, 7, 11, 30), on, {})).toBe('morning')
    expect(reminderDue(new Date(2026, 10, 7, 11, 30), on, { morning: '2026-11-07' })).toBeNull()
    expect(reminderDue(new Date(2026, 10, 7, 15, 0), on, { morning: '2026-11-07' })).toBe('afternoon')
    expect(reminderDue(new Date(2026, 10, 7, 15, 0), on, { morning: '2026-11-07', afternoon: '2026-11-07' })).toBeNull()
    expect(reminderDue(new Date(2026, 10, 7, 21, 0), on, {})).toBeNull()
    expect(reminderDue(new Date(2026, 10, 7, 9, 0), { morning: false, afternoon: true }, {})).toBeNull()
    expect(reminderDue(new Date(2026, 10, 8, 9, 0), on, { morning: '2026-11-07' })).toBe('morning')
  })
})
