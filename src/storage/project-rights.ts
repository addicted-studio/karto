import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_RIGHT, isProjectRight, type ProjectRight } from '../shared/project-rights'

/**
 * What agents may do, project by project. It is kept on this Mac beside the settings, not in the folder: nothing an
 * agent can write, and no sync, can widen it. A file that cannot be read makes every project ask.
 */
const fileOf = (directory: string): string => join(directory, 'project-rights.json')

/** Null when the file is there and cannot be read: then every project asks, whatever it was set to. */
function readAll(directory: string): Record<string, Record<string, unknown>> | null {
  let text: string
  try {
    text = readFileSync(fileOf(directory), 'utf8')
  } catch {
    return {}
  }
  try {
    const parsed = JSON.parse(text) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, Record<string, unknown>> : null
  } catch {
    return null
  }
}

export function projectRights(directory: string, vaultId: string): Record<string, ProjectRight> {
  const stored = readAll(directory)?.[vaultId]
  if (typeof stored !== 'object' || stored === null) return {}
  return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, ProjectRight] => isProjectRight(entry[1])))
}

export function projectRight(directory: string, vaultId: string | null, projectId: string | null): ProjectRight {
  if (readAll(directory) === null) return 'suggest'
  return vaultId && projectId ? projectRights(directory, vaultId)[projectId] ?? DEFAULT_RIGHT : DEFAULT_RIGHT
}

export function setProjectRight(directory: string, vaultId: string, projectId: string, right: ProjectRight): void {
  const all = readAll(directory) ?? {}
  const next = { ...projectRights(directory, vaultId) }
  if (right === DEFAULT_RIGHT) delete next[projectId]
  else next[projectId] = right
  mkdirSync(directory, { recursive: true })
  const target = fileOf(directory)
  writeFileSync(`${target}.tmp`, `${JSON.stringify({ ...all, [vaultId]: next }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(`${target}.tmp`, target)
}
