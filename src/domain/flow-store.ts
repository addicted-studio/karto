import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { boardFromJson, boardToJson } from '../shared/boards'
import { builtinBoards, type BoardView, type ProjectIcon, type ProjectRecord } from '../shared/tasks'
import { isIconFileName, isSingleEmoji } from './project-icon'
import type { ConflictRecord } from '../shared/workspace'
import { errorCode } from './fs-error'
import { readFileRevision } from './revision'
import { sha256 } from './revision'
import { writeAtomic } from './write-service'
import { resolveVaultRelative } from './vault-tree'

export interface FlowState {
  flowReady: boolean
  flowError: string | null
  projects: ProjectRecord[]
  storedBoards: BoardView[] | null
}

export interface VaultReady {
  ok: true
  vaultId: string
  backups: string
}

export interface VaultRefused {
  ok: false
  message: string
}

const EMPTY_PROJECTS = { schema: 1, projects: [] as const }
const EMPTY_BOARDS = { schema: 1, boards: builtinBoards().map((board) => boardToJson(board)) }

export function readFlowState(vaultRoot: string): FlowState {
  const directory = join(vaultRoot, '.karto')
  const presence = inspectDirectory(directory)
  if (presence === 'missing') return { flowReady: false, flowError: null, projects: [], storedBoards: null }
  if (presence !== 'directory') {
    return {
      flowReady: false,
      flowError: presence,
      projects: [],
      storedBoards: null,
    }
  }
  const errors: string[] = []
  const projectsFile = readJson(join(directory, 'projects.json'))
  const boardsFile = readJson(join(directory, 'boards.json'))
  const vaultFile = readJson(join(directory, 'vault.json'))
  let projects: ProjectRecord[] = []
  if (projectsFile.kind === 'missing') projects = []
  else if (projectsFile.kind === 'error') errors.push(projectsFile.message)
  else {
    const parsed = parseProjects(projectsFile.value)
    if (!parsed.ok) errors.push(parsed.message)
    else projects = parsed.projects
  }
  let storedBoards: BoardView[] | null = null
  if (boardsFile.kind === 'file') {
    const parsed = parseBoards(boardsFile.value)
    if (!parsed.ok) errors.push(parsed.message)
    else storedBoards = parsed.boards
  } else if (boardsFile.kind === 'error') errors.push(boardsFile.message)
  if (vaultFile.kind === 'error') errors.push(vaultFile.message)
  else if (vaultFile.kind === 'file') {
    const id = vaultId(vaultFile.value)
    if (!id) errors.push('.karto/vault.json has no folder id. Karto did not replace it')
  }
  const flowReady = vaultFile.kind === 'file' || projectsFile.kind === 'file' || boardsFile.kind === 'file'
  return { flowReady, flowError: errors.length > 0 ? errors.join(' ') : null, projects, storedBoards }
}

export function ensureVault(vaultRoot: string, supportDirectory: string): VaultReady | VaultRefused {
  const directory = join(vaultRoot, '.karto')
  const created = ensureDirectory(directory)
  if (created) return { ok: false, message: created }
  const vaultPath = join(directory, 'vault.json')
  const existing = readJson(vaultPath)
  if (existing.kind === 'error') return { ok: false, message: existing.message }
  if (existing.kind === 'file') {
    const id = vaultId(existing.value)
    if (!id) return { ok: false, message: '.karto/vault.json has no folder id. Karto did not replace it' }
    return { ok: true, vaultId: id, backups: backupDirectory(supportDirectory, id) }
  }
  const id = randomUUID()
  const backups = backupDirectory(supportDirectory, id)
  try {
    writeJson(vaultPath, { schema: 1, id }, backups)
    if (!existsFile(join(directory, 'projects.json'))) writeJson(join(directory, 'projects.json'), EMPTY_PROJECTS, backups)
    if (!existsFile(join(directory, 'boards.json'))) writeJson(join(directory, 'boards.json'), EMPTY_BOARDS, backups)
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Karto could not set up this folder' }
  }
  return { ok: true, vaultId: id, backups }
}

export function writeProjects(vaultRoot: string, projects: readonly ProjectRecord[], backups: string): void {
  writeJson(join(vaultRoot, '.karto', 'projects.json'), {
    schema: 1,
    projects: projects.map((project) => ({
      id: project.id,
      name: project.name,
      archived: project.archived,
      icon: project.icon,
      ...(project.folders && project.folders.length > 0 ? { folders: project.folders } : {}),
      created_at: project.createdAt,
      updated_at: project.updatedAt,
    })),
  }, backups)
}

export function writeBoards(vaultRoot: string, boards: readonly BoardView[], backups: string): void {
  writeJson(join(vaultRoot, '.karto', 'boards.json'), {
    schema: 1,
    boards: boards.map((board) => boardToJson(board)),
  }, backups)
}

export function conflictDirectory(supportDirectory: string, vaultRoot: string): string {
  return join(supportDirectory, 'conflicts', sha256(Buffer.from(vaultRoot)).slice(0, 16))
}

/** Every record on disk, newest first, repeats included. */
export function readAllConflicts(supportDirectory: string, vaultRoot: string): ConflictRecord[] {
  const directory = conflictDirectory(supportDirectory, vaultRoot)
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return []
    return []
  }
  const records: ConflictRecord[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const parsed = readJson(join(directory, name))
    if (parsed.kind !== 'file') continue
    const record = conflictFromJson(name, parsed.value)
    if (record) records.push(record)
  }
  records.sort((left, right) => right.at.localeCompare(left.at))
  return records
}

/** What the person sees: one per file, the newest; none for a file that already holds the kept-aside text. */
export function readConflicts(supportDirectory: string, vaultRoot: string): ConflictRecord[] {
  const records = readAllConflicts(supportDirectory, vaultRoot)
  // One per file, the newest; and none for a file that already holds the kept-aside text.
  const seen = new Set<string>()
  return records.filter((record) => {
    const key = `${record.taskId ?? ''}\u0000${record.path}`
    if (seen.has(key)) return false
    seen.add(key)
    return !(record.taskId === null && fileHolds(vaultRoot, record.path, record.attemptedBody))
  })
}

function fileHolds(vaultRoot: string, relativePath: string, text: string): boolean {
  try {
    return readFileSync(resolveVaultRelative(vaultRoot, relativePath), 'utf8') === text
  } catch {
    return false
  }
}

export function writeConflict(supportDirectory: string, vaultRoot: string, record: ConflictRecord): void {
  const directory = conflictDirectory(supportDirectory, vaultRoot)
  mkdirSync(directory, { recursive: true })
  writeJson(join(directory, record.id), {
    path: record.path,
    task_id: record.taskId,
    at: record.at,
    message: record.message,
    disk: record.disk,
    attempted_title: record.attemptedTitle,
    attempted_body: record.attemptedBody,
  }, directory)
}

export function removeConflict(supportDirectory: string, vaultRoot: string, id: string): void {
  if (!/^[\w.-]+$/.test(id)) return
  const target = join(conflictDirectory(supportDirectory, vaultRoot), id)
  try {
    const stat = lstatSync(target)
    if (stat.isSymbolicLink() || !stat.isFile()) return
    unlinkSync(target)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
}

function parseProjects(value: unknown): { ok: true; projects: ProjectRecord[] } | { ok: false; message: string } {
  if (!isRecord(value) || value.schema !== 1 || !Array.isArray(value.projects)) {
    return { ok: false, message: '.karto/projects.json is not a Karto project list. Karto did not replace it' }
  }
  const projects: ProjectRecord[] = []
  for (const entry of value.projects) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string') {
      return { ok: false, message: '.karto/projects.json has a project Karto cannot read. Karto did not replace it' }
    }
    if (typeof entry.archived !== 'boolean' || typeof entry.created_at !== 'string' || typeof entry.updated_at !== 'string') {
      return { ok: false, message: `.karto/projects.json has a project named ${entry.name} that Karto cannot read. Karto did not replace it` }
    }
    projects.push({
      id: entry.id,
      name: entry.name,
      archived: entry.archived,
      icon: parseIcon(entry.icon, entry.id),
      ...(Array.isArray(entry.folders) ? { folders: entry.folders.filter((item): item is string => typeof item === 'string') } : {}),
      createdAt: entry.created_at,
      updatedAt: entry.updated_at,
    })
  }
  return { ok: true, projects }
}

/** An icon Karto cannot read is dropped, not an error: the project list still loads. */
function parseIcon(value: unknown, projectId: string): ProjectIcon | null {
  if (!isRecord(value)) return null
  if (value.kind === 'emoji' && typeof value.value === 'string' && isSingleEmoji(value.value)) return { kind: 'emoji', value: value.value.trim() }
  if (value.kind === 'image' && typeof value.file === 'string' && isIconFileName(value.file, projectId)) return { kind: 'image', file: value.file }
  return null
}

function parseBoards(value: unknown): { ok: true; boards: BoardView[] } | { ok: false; message: string } {
  if (!isRecord(value) || value.schema !== 1 || !Array.isArray(value.boards)) {
    return { ok: false, message: '.karto/boards.json is not a Karto board list. Karto did not replace it' }
  }
  const boards: BoardView[] = []
  for (const entry of value.boards) {
    const board = boardFromJson(entry)
    if (!board) return { ok: false, message: '.karto/boards.json has a board Karto cannot read. Karto did not replace it' }
    boards.push(board)
  }
  return { ok: true, boards }
}

export function readVaultId(vaultRoot: string): string | null {
  const parsed = readJson(join(vaultRoot, '.karto', 'vault.json'))
  if (parsed.kind !== 'file') return null
  return vaultId(parsed.value)
}

function vaultId(value: unknown): string | null {
  if (!isRecord(value) || value.schema !== 1 || typeof value.id !== 'string' || value.id.trim().length === 0) return null
  return value.id
}

function conflictFromJson(fileName: string, value: unknown): ConflictRecord | null {
  if (!isRecord(value)) return null
  if (typeof value.path !== 'string' || typeof value.at !== 'string' || typeof value.message !== 'string') return null
  if (typeof value.disk !== 'string' || typeof value.attempted_title !== 'string' || typeof value.attempted_body !== 'string') return null
  return {
    id: fileName,
    path: value.path,
    taskId: typeof value.task_id === 'string' ? value.task_id : null,
    at: value.at,
    message: value.message,
    disk: value.disk,
    attemptedTitle: value.attempted_title,
    attemptedBody: value.attempted_body,
  }
}

export function writeJson(filePath: string, value: unknown, backups: string): void {
  mkdirSync(join(filePath, '..'), { recursive: true })
  const current = readFileRevision(filePath)
  writeAtomic({
    path: filePath,
    contents: Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8'),
    baseRevision: current?.revision ?? null,
    backupsRoot: backups,
  })
}

function backupDirectory(supportDirectory: string, vaultIdValue: string): string {
  return join(supportDirectory, 'vaults', vaultIdValue, 'versions')
}

export type JsonRead = { kind: 'missing' } | { kind: 'file'; value: unknown } | { kind: 'error'; message: string }

export function readJson(filePath: string): JsonRead {
  let text: string
  try {
    const stat = lstatSync(filePath)
    if (stat.isSymbolicLink()) return { kind: 'error', message: `${filePath} is a symbolic link. Karto did not change it` }
    if (!stat.isFile()) return { kind: 'error', message: `${filePath} is not a file. Karto did not replace it` }
    text = readFileSync(filePath, 'utf8')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { kind: 'missing' }
    return { kind: 'error', message: error instanceof Error ? error.message : `Karto could not read ${filePath}` }
  }
  try {
    return { kind: 'file', value: JSON.parse(text) as unknown }
  } catch {
    return { kind: 'error', message: `${displayPath(filePath)} is not valid JSON. Karto did not replace it` }
  }
}

function existsFile(filePath: string): boolean {
  try {
    const stat = lstatSync(filePath)
    return stat.isFile() && !stat.isSymbolicLink()
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false
    throw error
  }
}

function inspectDirectory(directory: string): 'missing' | 'directory' | string {
  try {
    const stat = lstatSync(directory)
    if (stat.isSymbolicLink()) return `${directory} is a symbolic link. Karto did not use it`
    if (!stat.isDirectory()) return `${directory} is not a folder. Karto did not replace it`
    return 'directory'
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return 'missing'
    return error instanceof Error ? error.message : `Karto could not read ${directory}`
  }
}

function ensureDirectory(directory: string): string | null {
  const presence = inspectDirectory(directory)
  if (presence === 'directory') return null
  if (presence === 'missing') {
    try {
      mkdirSync(directory, { recursive: true })
      return null
    } catch (error) {
      return error instanceof Error ? error.message : `Karto could not create ${directory}`
    }
  }
  return presence
}

function displayPath(filePath: string): string {
  const marker = `${join('.karto')}`
  const index = filePath.lastIndexOf(marker)
  return index === -1 ? filePath : filePath.slice(index)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
