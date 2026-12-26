/**
 * Whether an agent's change is written at once, the earlier version kept, or waits for the person. Since 06.12
 * nothing waits but deletions, files that steer agents (AGENTS.md, CLAUDE.md), folders another app keeps (Daisy's),
 * and projects set to read or suggest. Task files count as notes here: an agent that makes or moves a task through
 * the notes tools gets it written, as one that writes the file directly does; the task's own project decides.
 */
import { sourceOwning } from './note-save'
import { mayWrite, ownerOf, steersAgents, type FileOwner } from './project-files'
import { projectRight } from '../storage/project-rights'

export function isTaskFile(path: string): boolean {
  const parts = path.replace(/\\/g, '/').replace(/^\/+/, '').split('/')
  return parts.length === 2 && parts[0]!.toLowerCase() === 'tasks' && /\.md$/i.test(parts[1]!) && !steersAgents(path) && !parts[1]!.startsWith('.')
}

/** The project a task file names in its header, if any. */
export function taskProjectId(text: string): string | null {
  const found = /^\s*project_id:\s*["']?([A-Za-z0-9_-]+)["']?\s*$/m.exec(text)
  return found && found[1] !== 'null' ? found[1]! : null
}

export function writesAtOnce(input: {
  vaultRoot: string
  supportDirectory: string
  vaultId: string | null
  projects: readonly FileOwner[]
  path: string
  kind: 'add' | 'update' | 'delete'
  afterText: string
}): boolean {
  if (input.kind === 'delete' || sourceOwning(input.vaultRoot, input.path)) return false
  const allowed = (projectId: string | null): boolean => ['notes', 'own'].includes(projectRight(input.supportDirectory, input.vaultId, projectId))
  if (isTaskFile(input.path)) return allowed(taskProjectId(input.afterText))
  return mayWrite(input.path) && allowed(ownerOf(input.projects, input.path))
}
