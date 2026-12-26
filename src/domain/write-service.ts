import { randomBytes } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { WriteConflictError } from './errors'
import { readFileRevision, revisionsEqual, sha256, type FileRevision } from './revision'

export interface AtomicWriteOptions {
  path: string
  contents: Buffer
  baseRevision: FileRevision | null
  backupsRoot: string
}

export interface AtomicWriteResult {
  revision: FileRevision
  backupPath: string | null
}

export function writeAtomic(options: AtomicWriteOptions): AtomicWriteResult {
  const current = readCurrent(options.path)
  assertBaseRevision(options, current)

  let backupPath: string | null = null
  if (current) {
    backupPath = backupPrevious(options.path, options.backupsRoot, current.bytes, current.revision)
  }

  const temporary = join(dirname(options.path), `.${basename(options.path)}.${randomBytes(8).toString('hex')}.karto-tmp`)
  try {
    writeTemp(temporary, options.contents)
    const again = readCurrent(options.path)
    if (!samePresence(current, again)) {
      throw conflict(options, current?.revision ?? null, again?.revision ?? null, 'The file changed while it was being saved')
    }
    renameSync(temporary, options.path)
    fsyncDirectory(dirname(options.path))
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // The temp file may already have been renamed or never created.
    }
    throw error
  }

  const written = readFileRevision(options.path)
  if (!written) {
    throw new Error(`Write completed but ${options.path} is missing`)
  }
  return { revision: written.revision, backupPath }
}

function readCurrent(filePath: string): { bytes: Buffer; revision: FileRevision } | null {
  try {
    const stat = lstatSync(filePath, { bigint: false })
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to write through a symlink: ${filePath}`)
    }
  } catch (error) {
    if (isEnoent(error)) return null
    throw error
  }
  return readFileRevision(filePath)
}

function assertBaseRevision(
  options: AtomicWriteOptions,
  current: { bytes: Buffer; revision: FileRevision } | null,
): void {
  if (options.baseRevision === null) {
    if (current) {
      throw conflict(options, null, current.revision, 'The file already exists')
    }
    return
  }
  if (!current || !revisionsEqual(options.baseRevision, current.revision)) {
    throw conflict(
      options,
      options.baseRevision,
      current?.revision ?? null,
      'The file changed since it was read. Both versions were kept; nothing was overwritten',
    )
  }
}

function conflict(
  options: AtomicWriteOptions,
  expected: FileRevision | null,
  actual: FileRevision | null,
  message: string,
): WriteConflictError {
  return new WriteConflictError({
    path: options.path,
    expected,
    actual,
    attempted: options.contents,
    message,
  })
}

function samePresence(
  before: { revision: FileRevision } | null,
  after: { revision: FileRevision } | null,
): boolean {
  if (!before && !after) return true
  if (!before || !after) return false
  return revisionsEqual(before.revision, after.revision)
}

function backupPrevious(filePath: string, backupsRoot: string, bytes: Buffer, revision: FileRevision): string {
  const folder = join(backupsRoot, sha256(Buffer.from(filePath)).slice(0, 16))
  mkdirSync(folder, { recursive: true })
  const destination = join(folder, `${revision.mtimeNs}-${basename(filePath)}`)
  const temporary = `${destination}.${randomBytes(4).toString('hex')}.karto-tmp`
  try {
    writeTemp(temporary, bytes)
    renameSync(temporary, destination)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // already removed
    }
    throw error
  }
  return destination
}

function writeTemp(filePath: string, contents: Buffer): void {
  const fd = openSync(filePath, 'w')
  try {
    let offset = 0
    while (offset < contents.length) {
      offset += writeSync(fd, contents, offset, contents.length - offset)
    }
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function fsyncDirectory(directory: string): void {
  let fd: number | null = null
  try {
    fd = openSync(directory, 'r')
    fsyncSync(fd)
  } catch {
    // Some filesystems do not support directory fsync. The file fsync and rename already happened.
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ENOENT'
}
