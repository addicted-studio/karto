import { lstatSync, openSync, readdirSync, readSync, closeSync, type BigIntStats, type Dirent } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { errorCode } from './fs-error'
import { readFlowId } from './frontmatter'
import { isSkippedDirectoryName } from './vault-ignore'
import { isIcloudPlaceholderName } from './vault-tree'

const SCAN_READ_LIMIT = 1_048_576

export interface ScannedFile {
  path: string
  kind: 'task' | 'note' | 'invalid' | 'binary'
  flowId: string | null
  error?: string
  bytes: number
}

export interface DuplicateTaskId {
  id: string
  paths: string[]
}

export interface VaultScan {
  files: ScannedFile[]
  duplicates: DuplicateTaskId[]
}

export function scanVault(root: string): VaultScan {
  const files: ScannedFile[] = []
  walk(root, root, files, true)
  files.sort((left, right) => left.path.localeCompare(right.path))
  const byId = new Map<string, string[]>()
  for (const file of files) {
    if (!file.flowId) continue
    const paths = byId.get(file.flowId) ?? []
    paths.push(file.path)
    byId.set(file.flowId, paths)
  }
  const duplicates = [...byId.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([id, paths]) => ({ id, paths }))
    .sort((left, right) => left.id.localeCompare(right.id))
  return { files, duplicates }
}

/**
 * The same walk and skip rules as scanVault, without opening any file.
 * The search index reads each note itself, so reading it here too doubled the work.
 */
export function listMarkdownPaths(root: string): string[] {
  const files: ScannedFile[] = []
  walk(root, root, files, false)
  return files.filter((file) => file.kind === 'note').map((file) => file.path).sort((left, right) => left.localeCompare(right))
}

export function assertUniqueTask(scan: VaultScan, taskId: string): ScannedFile {
  const matches = scan.files.filter((file) => file.flowId === taskId)
  if (matches.length === 0) {
    throw new Error(`No task with id ${taskId}`)
  }
  if (matches.length > 1) {
    throw new Error(`Duplicate task id ${taskId} in ${matches.map((file) => file.path).join(', ')}. No file was chosen`)
  }
  const match = matches[0]
  if (!match) throw new Error(`No task with id ${taskId}`)
  if (match.kind === 'invalid') {
    throw new Error(match.error ?? `Invalid task file ${match.path}`)
  }
  return match
}

function walk(root: string, directory: string, files: ScannedFile[], read: boolean): void {
  let entries: Dirent[]
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    files.push({
      path: relative(root, directory),
      kind: 'invalid',
      flowId: null,
      error: error instanceof Error ? error.message : String(error),
      bytes: 0,
    })
    return
  }
  for (const entry of entries) {
    if (entry.name === '.' || entry.name === '..') continue
    const absolute = join(directory, entry.name)
    const rel = relative(root, absolute).split(sep).join('/')
    let stat: BigIntStats
    try {
      stat = lstatSync(absolute, { bigint: true })
    } catch (error) {
      files.push({
        path: rel,
        kind: 'invalid',
        flowId: null,
        error: error instanceof Error ? error.message : String(error),
        bytes: 0,
      })
      continue
    }
    if (stat.isSymbolicLink()) continue
    if (stat.isDirectory()) {
      if (isSkippedDirectoryName(entry.name)) continue
      walk(root, absolute, files, read)
      continue
    }
    if (!stat.isFile()) continue
    if (!entry.name.endsWith('.md')) continue
    if (!read) {
      files.push({ path: rel, kind: 'note', flowId: null, bytes: Number(stat.size) })
      continue
    }
    files.push(describeCached(absolute, rel, stat))
  }
}

/**
 * What a file was last time, kept while the file stays the same on disk (same inode, size, and both
 * times to the nanosecond). The walk runs for every list of tasks; without this it opened every note
 * in the folder each time, which on a folder of a couple of thousand notes is half a second of the
 * main process, several times a second.
 */
const described = new Map<string, { stamp: string; file: ScannedFile }>()
const DESCRIBED_LIMIT = 100_000

function describeCached(absolute: string, rel: string, stat: BigIntStats): ScannedFile {
  const stamp = `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  const known = described.get(absolute)
  if (known && known.stamp === stamp && known.file.path === rel) return { ...known.file }
  const file = describeMarkdown(absolute, rel, Number(stat.size))
  // A file that could not be read is asked again next time: iCloud may have brought it down since.
  if (file.kind === 'task' || file.kind === 'note') {
    if (described.size >= DESCRIBED_LIMIT) described.clear()
    described.set(absolute, { stamp, file: { ...file } })
  } else {
    described.delete(absolute)
  }
  return file
}

function describeMarkdown(absolute: string, rel: string, size: number): ScannedFile {
  if (isIcloudPlaceholderName(rel)) {
    return { path: rel, kind: 'binary', flowId: null, error: `${rel}: This file is still in iCloud and has not been downloaded`, bytes: size }
  }
  if (size > SCAN_READ_LIMIT) {
    return { path: rel, kind: 'invalid', flowId: null, error: `${rel}: This note is larger than Karto reads. It was left unchanged`, bytes: size }
  }
  let bytes: Buffer
  try {
    bytes = readOnly(absolute, size)
  } catch (error) {
    const code = errorCode(error)
    const icloud = code === 'EAGAIN' || code === 'EBUSY' || code === 'ENOTSUP' || code === 'EDEADLK'
    return {
      path: rel,
      kind: icloud ? 'binary' : 'invalid',
      flowId: null,
      error: icloud ? `${rel}: This file is still in iCloud and has not been downloaded` : `${rel}: Karto could not read this file`,
      bytes: size,
    }
  }
  const parsed = readFlowId(bytes)
  if (parsed.error) {
    return { path: rel, kind: 'invalid', flowId: null, error: `${rel}: ${parsed.error}`, bytes: bytes.length }
  }
  if (parsed.id) {
    return { path: rel, kind: 'task', flowId: parsed.id, bytes: bytes.length }
  }
  return { path: rel, kind: 'note', flowId: null, bytes: bytes.length }
}

function readOnly(filePath: string, size: number): Buffer {
  const fd = openSync(filePath, 'r')
  try {
    const buffer = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const read = readSync(fd, buffer, offset, size - offset, offset)
      if (read === 0) break
      offset += read
    }
    return offset === size ? buffer : buffer.subarray(0, offset)
  } finally {
    closeSync(fd)
  }
}
