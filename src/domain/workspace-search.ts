/**
 * The search box finds more than notes: projects, tasks and agents by name, each in its own group above the pages.
 * Matching is by words, in any order, ignoring case and ё/е.
 */
import type { HelperRecord } from '../shared/helpers'
import type { ProjectRecord } from '../shared/tasks'
import { isFinished } from '../shared/tasks'
import type { TaskSnapshot } from '../shared/workspace'

export interface WorkspaceHits {
  projects: ProjectRecord[]
  tasks: TaskSnapshot[]
  helpers: HelperRecord[]
  /** More tasks matched than are listed. */
  moreTasks: number
}

const TASK_LIMIT = 12

function fold(text: string): string {
  return text.toLocaleLowerCase().replace(/ё/g, 'е')
}

function words(query: string): string[] {
  return fold(query).split(/\s+/).filter((word) => word.length > 0)
}

const matches = (text: string, wanted: string[]): boolean => {
  const folded = fold(text)
  return wanted.every((word) => folded.includes(word))
}

export function searchWorkspace(query: string, data: { projects: ProjectRecord[]; tasks: TaskSnapshot[]; helpers: HelperRecord[] } | null): WorkspaceHits {
  const wanted = words(query)
  // A tag search (`#tag`) is about notes only.
  if (!data || wanted.length === 0 || query.trim().startsWith('#')) return { projects: [], tasks: [], helpers: [], moreTasks: 0 }
  const projects = data.projects.filter((project) => matches(project.name, wanted))
    .sort((a, b) => Number(a.archived) - Number(b.archived))
  // A task is found by its title, or by its text when every word is there; open work first, the newest on top.
  const byTitle = data.tasks.filter((task) => matches(task.title, wanted))
  const byBody = data.tasks.filter((task) => !byTitle.includes(task) && matches(task.body ?? '', wanted))
  const rank = (task: TaskSnapshot): number => (isFinished(task.status) ? 1 : 0)
  const order = (a: TaskSnapshot, b: TaskSnapshot): number => rank(a) - rank(b) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
  const tasks = [...byTitle.sort(order), ...byBody.sort(order)]
  const helpers = data.helpers.filter((helper) => matches(helper.name, wanted))
  return { projects, tasks: tasks.slice(0, TASK_LIMIT), helpers, moreTasks: Math.max(0, tasks.length - TASK_LIMIT) }
}
