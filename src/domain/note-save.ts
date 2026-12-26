import { randomUUID } from 'node:crypto'
import { lstatSync, renameSync } from 'node:fs'
import type { RevisionStamp } from '../shared/tasks'
import type { ConflictRecord } from '../shared/workspace'
import { removeConflict, readAllConflicts, writeConflict } from './flow-store'
import { errorCode } from './fs-error'
import { findSources } from '../sources/scan'
import { readFileRevision, revisionsEqual, type FileRevision } from './revision'
import { MAX_NOTE_BYTES, resolveVaultRelative, VaultPathError } from './vault-tree'
import { listStoredVersions, noteBackupRoot, readStoredVersion, type StoredVersion } from './versions'
import { writeAtomic } from './write-service'
import { fileVersions, readFileVersion } from './history'
import { authorsOf, blobId } from './authors'

export interface NoteWriteInput {
  vaultRoot: string
  supportDirectory: string
  relativePath: string
  text: string
  expected: RevisionStamp
  /** False for an agent's suggestion: the suggestion keeps its own text, so no record of a kept-aside edit is made. */
  keepConflict?: boolean
}

export interface NoteVersionInfo {
  id: string
  bytes: number
  savedAtMs: number
  who?: string | null
}

export type NoteWriteResult =
  | {
      ok: true
      code: 'unchanged' | 'saved' | 'renamed'
      relativePath: string
      revision: FileRevision
      text: string
      versionId: string | null
    }
  | {
      ok: false
      code: 'conflict'
      message: string
      relativePath: string
      revision: FileRevision | null
      conflict: ConflictRecord
    }
  | {
      ok: false
      code: 'missing' | 'denied' | 'invalid' | 'not_text' | 'too_large' | 'read_only'
      message: string
      relativePath: string
    }

/** The name of the source app whose folder holds this path, or null when Karto owns it. */
export function sourceOwning(vaultRoot: string, relativePath: string): string | null {
  const path = relativePath.replace(/\\/g, '/').replace(/^\.\//, '')
  for (const source of findSources(vaultRoot)) {
    if (path === source.path || path.startsWith(`${source.path}/`)) return source.manifest?.source.name ?? 'Daisy'
  }
  return null
}

export function saveNote(input: NoteWriteInput): NoteWriteResult {
  return writeNote(input, Buffer.from(input.text, 'utf8'))
}

export function renameNote(input: NoteWriteInput & { nextTitle: string }): NoteWriteResult {
  const fileName = markdownFileName(input.nextTitle)
  if (!fileName) {
    return { ok: false, code: 'invalid', relativePath: input.relativePath, message: 'That name cannot be used for a note' }
  }
  const currentName = input.relativePath.split('/').pop() ?? input.relativePath
  if (fileName === currentName) {
    return {
      ok: true,
      code: 'unchanged',
      relativePath: input.relativePath,
      revision: input.expected,
      text: input.text,
      versionId: null,
    }
  }
  const parent = input.relativePath.includes('/') ? input.relativePath.slice(0, input.relativePath.lastIndexOf('/')) : ''
  const nextRelative = parent.length > 0 ? `${parent}/${fileName}` : fileName
  const located = locate(input)
  if (!('ready' in located)) return located
  let destination: string
  try {
    destination = resolveVaultRelative(input.vaultRoot, nextRelative)
  } catch (error) {
    return {
      ok: false,
      code: 'invalid',
      relativePath: input.relativePath,
      message: error instanceof VaultPathError ? error.message : 'That name cannot be used for a note',
    }
  }
  if (fileExists(destination)) {
    return { ok: false, code: 'invalid', relativePath: input.relativePath, message: 'A file with that name is already in this folder. Karto did not rename the note' }
  }
  const current = readCurrent(input.relativePath, located.absolute)
  if (!('ready' in current)) return current
  if (!revisionsEqual(input.expected, current.revision)) {
    return {
      ok: false,
      code: 'invalid',
      relativePath: input.relativePath,
      message: 'This note changed on disk, so Karto did not rename it',
    }
  }
  try {
    renameSync(located.absolute, destination)
  } catch (error) {
    return {
      ok: false,
      code: codeFor(error),
      relativePath: input.relativePath,
      message: error instanceof Error ? error.message : 'Karto could not rename this note',
    }
  }
  const moved = readFileRevision(destination)
  return {
    ok: true,
    code: 'renamed',
    relativePath: nextRelative,
    revision: moved?.revision ?? current.revision,
    text: moved ? moved.bytes.toString('utf8') : current.bytes.toString('utf8'),
    versionId: null,
  }
}

export function holdNoteConflict(input: NoteWriteInput): NoteWriteResult {
  const located = locate(input)
  if (!('ready' in located)) return located
  const current = readCurrent(input.relativePath, located.absolute)
  if (!('ready' in current)) return current
  const attempted = Buffer.from(input.text, 'utf8')
  if (attempted.equals(current.bytes)) {
    return { ok: true, code: 'unchanged', relativePath: input.relativePath, revision: current.revision, text: input.text, versionId: null }
  }
  if (revisionsEqual(input.expected, current.revision)) {
    return { ok: true, code: 'unchanged', relativePath: input.relativePath, revision: current.revision, text: current.bytes.toString('utf8'), versionId: null }
  }
  return conflictResult(input, current.bytes, current.revision, attempted)
}

export function restoreNoteVersion(input: NoteWriteInput & { versionId: string }): NoteWriteResult {
  const located = locate(input)
  if (!('ready' in located)) return located
  const bytes = versionBytes(input.vaultRoot, input.supportDirectory, located.absolute, input.relativePath, input.versionId)
  if (!bytes) {
    return { ok: false, code: 'missing', relativePath: input.relativePath, message: 'That previous version is no longer available' }
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return { ok: false, code: 'not_text', relativePath: input.relativePath, message: 'That previous version is not valid UTF-8. Karto did not restore it' }
  }
  return writeNote(input, bytes)
}

export function listNoteVersions(vaultRoot: string, supportDirectory: string, relativePath: string): { ok: true; versions: NoteVersionInfo[] } | { ok: false; message: string } {
  let absolute: string
  try {
    absolute = resolveVaultRelative(vaultRoot, relativePath)
  } catch (error) {
    return { ok: false, message: error instanceof VaultPathError ? error.message : 'The path is not valid' }
  }
  const authors = authorsOf(supportDirectory, vaultRoot, relativePath)
  const stored = listStoredVersions(supportDirectory, vaultRoot, absolute).map((version) => {
    const bytes = readStoredVersion(supportDirectory, vaultRoot, absolute, version.id)
    return { ...versionInfo(version), who: bytes ? authors.get(blobId(bytes)) ?? null : null }
  })
  const snapshots = fileVersions(vaultRoot, relativePath).map((version) => ({ id: `${SNAPSHOT_PREFIX}${version.id}`, bytes: version.bytes, savedAtMs: version.savedAtMs, who: version.blob ? authors.get(version.blob) ?? null : null }))
  return {
    ok: true,
    versions: [...stored, ...snapshots].sort((left, right) => right.savedAtMs - left.savedAtMs),
  }
}

/** A version id that names a snapshot of the folder rather than a copy Karto kept when it saved. */
export const SNAPSHOT_PREFIX = 'snap:'

function versionBytes(vaultRoot: string, supportDirectory: string, absolute: string, relativePath: string, versionId: string): Buffer | null {
  if (versionId.startsWith(SNAPSHOT_PREFIX)) return readFileVersion(vaultRoot, versionId.slice(SNAPSHOT_PREFIX.length), relativePath)
  return readStoredVersion(supportDirectory, vaultRoot, absolute, versionId)
}

export function readNoteVersionText(
  vaultRoot: string,
  supportDirectory: string,
  relativePath: string,
  versionId: string,
): { ok: true; text: string } | { ok: false; message: string } {
  let absolute: string
  try {
    absolute = resolveVaultRelative(vaultRoot, relativePath)
  } catch (error) {
    return { ok: false, message: error instanceof VaultPathError ? error.message : 'The path is not valid' }
  }
  const bytes = versionBytes(vaultRoot, supportDirectory, absolute, relativePath, versionId)
  if (!bytes) return { ok: false, message: 'That previous version is no longer available' }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  } catch {
    return { ok: false, message: 'That previous version is not valid UTF-8' }
  }
}

export function dismissNoteConflicts(supportDirectory: string, vaultRoot: string, relativePath: string): void {
  for (const record of readAllConflicts(supportDirectory, vaultRoot)) {
    if (record.path === relativePath && record.taskId === null) removeConflict(supportDirectory, vaultRoot, record.id)
  }
}

function writeNote(input: NoteWriteInput, next: Buffer): NoteWriteResult {
  const located = locate(input)
  if (!('ready' in located)) return located
  if (next.byteLength > MAX_NOTE_BYTES) {
    return {
      ok: false,
      code: 'too_large',
      relativePath: input.relativePath,
      message: 'This note is over 1 MB. Karto did not save it',
    }
  }
  const current = readCurrent(input.relativePath, located.absolute)
  if (!('ready' in current)) return current
  if (next.equals(current.bytes)) {
    return {
      ok: true,
      code: 'unchanged',
      relativePath: input.relativePath,
      revision: current.revision,
      text: current.bytes.toString('utf8'),
      versionId: null,
    }
  }
  if (!revisionsEqual(input.expected, current.revision)) {
    return conflictResult(input, current.bytes, current.revision, next)
  }
  try {
    const written = writeAtomic({
      path: located.absolute,
      contents: next,
      baseRevision: current.revision,
      backupsRoot: noteBackupRoot(input.supportDirectory, input.vaultRoot),
    })
    dismissNoteConflicts(input.supportDirectory, input.vaultRoot, input.relativePath)
    const saved = readFileRevision(located.absolute)
    return {
      ok: true,
      code: 'saved',
      relativePath: input.relativePath,
      revision: saved?.revision ?? written.revision,
      text: next.toString('utf8'),
      versionId: written.backupPath ? versionFileName(written.backupPath) : null,
    }
  } catch (error) {
    const again = readFileRevision(located.absolute)
    if (again && !revisionsEqual(input.expected, again.revision)) {
      return conflictResult(input, again.bytes, again.revision, next)
    }
    return {
      ok: false,
      code: codeFor(error),
      relativePath: input.relativePath,
      message: error instanceof Error ? error.message : 'Karto could not save this note',
    }
  }
}

function conflictResult(input: NoteWriteInput, disk: Buffer, revision: FileRevision, attempted: Buffer): NoteWriteResult {
  let diskText = ''
  let attemptedText = ''
  try {
    diskText = new TextDecoder('utf-8', { fatal: true }).decode(disk)
    attemptedText = new TextDecoder('utf-8', { fatal: true }).decode(attempted)
  } catch {
    return { ok: false, code: 'not_text', relativePath: input.relativePath, message: 'This note is not valid UTF-8. Karto did not save it' }
  }
  const record: ConflictRecord = {
    id: `${Date.now()}-${randomUUID()}.json`,
    path: input.relativePath,
    taskId: null,
    at: new Date().toISOString(),
    message: `${input.relativePath} changed on disk, so Karto did not save over it. Both versions are kept`,
    disk: diskText,
    attemptedTitle: fileTitle(input.relativePath),
    attemptedBody: attemptedText,
  }
  if (input.keepConflict === false) return { ok: false, code: 'conflict', message: record.message, relativePath: input.relativePath, revision, conflict: record }
  try {
    // One record per file: a newer edit of the same note replaces the one kept before.
    dismissNoteConflicts(input.supportDirectory, input.vaultRoot, input.relativePath)
    writeConflict(input.supportDirectory, input.vaultRoot, record)
  } catch (error) {
    return {
      ok: false,
      code: 'conflict',
      message: error instanceof Error ? error.message : record.message,
      relativePath: input.relativePath,
      revision,
      conflict: record,
    }
  }
  return { ok: false, code: 'conflict', message: record.message, relativePath: input.relativePath, revision, conflict: record }
}

type Located = { ready: true; absolute: string } | Extract<NoteWriteResult, { ok: false }>
type CurrentRead = { ready: true; bytes: Buffer; revision: FileRevision } | Extract<NoteWriteResult, { ok: false }>

function locate(input: NoteWriteInput): Located {
  // Notes, and the Bases over them: a view switched to Board or Calendar is a write to its `.base`.
  const lower = input.relativePath.toLowerCase()
  if (!lower.endsWith('.md') && !lower.endsWith('.base')) {
    return { ok: false, code: 'not_text', relativePath: input.relativePath, message: 'Karto saves Markdown notes. This file was left unchanged' }
  }
  // Another app's folder (Daisy's meetings) is read here and written only by that app.
  const owner = sourceOwning(input.vaultRoot, input.relativePath)
  if (owner) {
    return { ok: false, code: 'read_only', relativePath: input.relativePath, message: `This file belongs to ${owner}. Karto shows it and does not change it; edit it in ${owner}` }
  }
  try {
    return { ready: true, absolute: resolveVaultRelative(input.vaultRoot, input.relativePath) }
  } catch (error) {
    return {
      ok: false,
      code: 'invalid',
      relativePath: input.relativePath,
      message: error instanceof VaultPathError ? error.message : 'The path is not valid',
    }
  }
}

function readCurrent(relativePath: string, absolute: string): CurrentRead {
  try {
    const current = readFileRevision(absolute)
    if (!current) return { ok: false, code: 'missing', relativePath, message: 'This note is no longer in the folder' }
    return { ready: true, bytes: current.bytes, revision: current.revision }
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EACCES' || code === 'EPERM') {
      return { ok: false, code: 'denied', relativePath, message: 'Karto does not have permission to save this note' }
    }
    return {
      ok: false,
      code: 'invalid',
      relativePath,
      message: error instanceof Error ? error.message : 'Karto could not read this note',
    }
  }
}

function versionInfo(version: StoredVersion): NoteVersionInfo {
  return { id: version.id, bytes: version.bytes, savedAtMs: version.savedAtMs }
}

function versionFileName(backupPath: string): string {
  const parts = backupPath.split(/[\\/]/)
  return parts[parts.length - 1] ?? backupPath
}

function fileTitle(relativePath: string): string {
  const name = relativePath.split('/').pop() ?? relativePath
  return name.replace(/\.md$/i, '')
}

function markdownFileName(title: string): string | null {
  const trimmed = title.trim()
  if (!trimmed || /[\\/\0]/.test(trimmed)) return null
  const stem = trimmed.replace(/\.md$/i, '')
  if (!stem || stem === '.' || stem === '..' || /[\\/\0]/.test(stem)) return null
  return `${stem}.md`
}

function fileExists(absolute: string): boolean {
  try {
    lstatSync(absolute)
    return true
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false
    throw error
  }
}

function codeFor(error: unknown): 'denied' | 'missing' | 'invalid' {
  const code = errorCode(error)
  if (code === 'EACCES' || code === 'EPERM') return 'denied'
  if (code === 'ENOENT') return 'missing'
  return 'invalid'
}
