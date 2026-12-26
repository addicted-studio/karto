import { describe, expect, it } from 'vitest'
import { searchWorkspace } from '../src/domain/workspace-search'

const project = (id: string, name: string, archived = false) => ({ id, name, archived }) as never
const task = (id: string, title: string, status = 'backlog', body = '', updatedAt = '2026-11-20') => ({ id, title, status, body, updatedAt, projectId: null }) as never
const helper = (id: string, name: string) => ({ id, name }) as never

describe('searchWorkspace', () => {
  const data = {
    projects: [project('p1', 'Atlas'), project('p2', 'Old atlas site', true), project('p3', 'Harbor')],
    tasks: [task('t1', 'Ответить Анне по Atlas', 'done'), task('t2', 'Atlas: новый лендинг'), task('t3', 'Разное', 'backlog', 'про atlas в тексте'), task('t4', 'Ёлка')],
    helpers: [helper('h1', 'Codex'), helper('h2', 'Claude')],
  }

  it('finds projects, tasks and agents by name, in groups', () => {
    const hits = searchWorkspace('atlas', data)
    expect(hits.projects.map((item) => item.id)).toEqual(['p1', 'p2'])
    // Open work first, matches in the title before matches in the text.
    expect(hits.tasks.map((item) => item.id)).toEqual(['t2', 't1', 't3'])
    expect(searchWorkspace('cod', data).helpers.map((item) => item.id)).toEqual(['h1'])
  })

  it('takes words in any order and ё as е', () => {
    expect(searchWorkspace('лендинг atlas', data).tasks.map((item) => item.id)).toEqual(['t2'])
    expect(searchWorkspace('елка', data).tasks.map((item) => item.id)).toEqual(['t4'])
  })

  it('leaves a tag search to the notes', () => {
    expect(searchWorkspace('#atlas', data)).toEqual({ projects: [], tasks: [], helpers: [], moreTasks: 0 })
  })
})
