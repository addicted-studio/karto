import { constants, lstatSync, readdirSync, type Dirent } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { errorCode } from './fs-error'
import { sha256, type FileRevision } from './revision'
import { isSkippedDirectoryName } from './vault-ignore'

export const MAX_NOTE_BYTES = 1_048_576
const WALK_LIMIT = 100_000

export type ListedKind = 'directory' | 'note' | 'file'

export interface ListedEntry {
  name: string
  relativePath: string
  kind: ListedKind
}

export class VaultPathError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VaultPathError'
  }
}

export type NoteRead =
  | { kind: 'text'; size: number; text: string; revision: FileRevision }
  | { kind: 'too_large'; size: number }
  | { kind: 'not_text'; size: number }
  | { kind: 'not_utf8'; size: number }
  | { kind: 'missing' }
  | { kind: 'denied' }
  | { kind: 'link' }
  | { kind: 'directory' }
  | { kind: 'icloud'; size: number }

export function isIcloudPlaceholderName(name: string): boolean {
  const base = name.split('/').pop() ?? name
  return base.endsWith('.icloud')
}

export function looksEvicted(stat: { size: number | bigint; blocks: number | bigint }, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'darwin') return false
  return Number(stat.size) > 0 && Number(stat.blocks) === 0
}

export interface WalkMatch {
  name: string
  relativePath: string
  kind: ListedKind
}

export interface RecentVaultNote {
  name: string
  relativePath: string
  modifiedAtMs: number
}

export function resolveVaultRelative(root: string, relativePath: string): string {
  if (relativePath.includes('\0')) {
    throw new VaultPathError('The path is not valid')
  }
  const slash = relativePath.replace(/\\/g, '/')
  if (slash.startsWith('/')) {
    throw new VaultPathError('The path must stay inside the folder')
  }
  const segments = slash.split('/').filter((segment) => segment.length > 0 && segment !== '.')
  if (segments.some((segment) => segment === '..')) {
    throw new VaultPathError('The path must stay inside the folder')
  }
  if (segments.some((segment) => isSkippedDirectoryName(segment))) {
    throw new VaultPathError('That path is outside the notes Karto lists')
  }
  const absolute = join(root, ...segments)
  const back = relative(root, absolute)
  if (back.startsWith('..') || isAbsolute(back)) {
    throw new VaultPathError('The path must stay inside the folder')
  }
  return absolute
}

export async function listVaultDirectory(root: string, relativePath: string): Promise<ListedEntry[]> {
  const absolute = resolveVaultRelative(root, relativePath)
  const stat = await lstat(absolute)
  if (stat.isSymbolicLink()) {
    throw new VaultPathError('Karto does not follow symbolic links')
  }
  if (!stat.isDirectory()) {
    const error = new Error('Not a directory') as NodeJS.ErrnoException
    error.code = 'ENOTDIR'
    throw error
  }
  const dirents = await readdir(absolute, { withFileTypes: true })
  const entries: ListedEntry[] = []
  for (const dirent of dirents) {
    const entry = describeDirent(relativePath, dirent)
    if (entry) entries.push(entry)
  }
  entries.sort(compareEntries)
  return entries
}

export async function readVaultNote(root: string, relativePath: string): Promise<NoteRead> {
  const absolute = resolveVaultRelative(root, relativePath)
  let stat
  try {
    stat = await lstat(absolute)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { kind: 'missing' }
    if (errorCode(error) === 'EACCES' || errorCode(error) === 'EPERM') return { kind: 'denied' }
    throw error
  }
  if (stat.isSymbolicLink()) return { kind: 'link' }
  if (stat.isDirectory()) return { kind: 'directory' }
  if (!stat.isFile()) return { kind: 'not_text', size: 0 }
  const size = numberSize(stat.size)
  if (isIcloudPlaceholderName(relativePath) || looksEvicted(stat)) return { kind: 'icloud', size }
  if (!isMarkdownName(statName(absolute))) return { kind: 'not_text', size }
  if (size > MAX_NOTE_BYTES) return { kind: 'too_large', size }

  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
  const handle = await open(absolute, flags)
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile()) return { kind: 'not_text', size: numberSize(opened.size) }
    const openedSize = numberSize(opened.size)
    if (openedSize > MAX_NOTE_BYTES) return { kind: 'too_large', size: openedSize }
    const buffer = Buffer.alloc(openedSize)
    let offset = 0
    while (offset < openedSize) {
      const { bytesRead } = await handle.read(buffer, offset, openedSize - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    const bytes = offset === openedSize ? buffer : buffer.subarray(0, offset)
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      return {
        kind: 'text',
        size: openedSize,
        text,
        revision: { mtimeNs: opened.mtimeNs.toString(), size: openedSize, sha256: sha256(Buffer.from(bytes)) },
      }
    } catch {
      return { kind: 'not_utf8', size: openedSize }
    }
  } catch (error) {
    if (errorCode(error) === 'ELOOP') return { kind: 'link' }
    if (errorCode(error) === 'EACCES' || errorCode(error) === 'EPERM') return { kind: 'denied' }
    const code = errorCode(error)
    if (code === 'EAGAIN' || code === 'EBUSY' || code === 'ENOTSUP' || code === 'EDEADLK') return { kind: 'icloud', size }
    throw error
  } finally {
    await handle.close()
  }
}

export async function searchVaultNames(
  root: string,
  query: string,
  limit = 100,
): Promise<{ matches: WalkMatch[]; truncated: boolean }> {
  const needle = query.trim().toLocaleLowerCase('en')
  if (needle.length === 0) return { matches: [], truncated: false }
  const matches: WalkMatch[] = []
  let truncated = false
  await walkVault(root, (item) => {
    const haystack = `${item.name}\n${item.relativePath}`.toLocaleLowerCase('en')
    if (!haystack.includes(needle)) return
    if (matches.length >= limit) {
      truncated = true
      return false
    }
    matches.push({ name: item.name, relativePath: item.relativePath, kind: item.kind })
  }, () => {
    truncated = true
  })
  matches.sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'en', { sensitivity: 'base', numeric: true }))
  return { matches, truncated }
}

/** Every note's vault-relative path, for resolving wiki links. */
export async function listVaultNotePaths(root: string): Promise<string[]> {
  const paths: string[] = []
  await walkVault(root, (item) => {
    if (item.kind === 'note') paths.push(item.relativePath)
  })
  return paths
}

/** Every note, file and folder of the vault. */
export async function listVaultPaths(root: string): Promise<{ paths: Array<{ path: string; note: boolean }>; truncated: boolean }> {
  const paths: Array<{ path: string; note: boolean }> = []
  let truncated = false
  await walkVault(root, (item) => {
    paths.push({ path: item.relativePath, note: item.kind === 'note' })
  }, () => {
    truncated = true
  })
  return { paths, truncated }
}

/** Every file of the vault by path, notes told apart, without the folders and without reading dates: for Go to…. */
export async function listVaultFilePaths(root: string): Promise<{ files: Array<{ path: string; note: boolean }>; truncated: boolean }> {
  const files: Array<{ path: string; note: boolean }> = []
  let truncated = false
  await walkVault(root, (item) => {
    if (item.kind !== 'directory') files.push({ path: item.relativePath, note: item.kind === 'note' })
  }, () => {
    truncated = true
  }, false)
  return { files, truncated }
}

/** Which of these files and folders are still in the vault, by the rules the lists go by. */
export async function existingVaultPaths(root: string, paths: readonly string[]): Promise<string[]> {
  const there = await Promise.all(paths.map(async (path) => {
    try {
      return !(await lstat(resolveVaultRelative(root, path))).isSymbolicLink()
    } catch (error) {
      // Only a file that is certainly gone counts as gone; one that cannot be read now may be back.
      if (error instanceof VaultPathError) return false
      return errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTDIR'
    }
  }))
  return paths.filter((_path, index) => there[index])
}

export interface VaultFileFacts {
  path: string
  size: number
  createdAtMs: number
  modifiedAtMs: number
}

/** Every file of the vault with its size and dates, for a base: a base lists pictures and PDFs as well as notes. */
export function listVaultFiles(root: string): VaultFileFacts[] {
  const files: VaultFileFacts[] = []
  const queue = ['']
  for (let index = 0; index < queue.length && files.length < WALK_LIMIT; index += 1) {
    const folder = queue[index]!
    let dirents: Dirent[]
    try {
      dirents = readdirSync(join(root, folder), { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      if (dirent.isSymbolicLink() || dirent.name.startsWith('.')) continue
      const path = joinRelative(folder, dirent.name)
      if (dirent.isDirectory()) {
        if (!isSkippedDirectoryName(dirent.name)) queue.push(path)
        continue
      }
      if (!dirent.isFile()) continue
      try {
        const stat = lstatSync(join(root, path))
        files.push({ path, size: stat.size, createdAtMs: stat.birthtimeMs || stat.mtimeMs, modifiedAtMs: stat.mtimeMs })
      } catch {
        // Gone since the folder was read.
      }
    }
  }
  return files
}

export async function listRecentVaultNotes(
  root: string,
  limit = 8,
): Promise<{ notes: RecentVaultNote[]; truncated: boolean }> {
  const notes: RecentVaultNote[] = []
  let truncated = false
  await walkVault(root, (item) => {
    if (item.kind !== 'note' || item.modifiedAtMs === null) return
    notes.push({ name: item.name, relativePath: item.relativePath, modifiedAtMs: item.modifiedAtMs })
  }, () => {
    truncated = true
  })
  notes.sort((left, right) => right.modifiedAtMs - left.modifiedAtMs || left.relativePath.localeCompare(right.relativePath, 'en'))
  return { notes: notes.slice(0, limit), truncated }
}

interface WalkItem {
  name: string
  relativePath: string
  kind: ListedKind
  modifiedAtMs: number | null
}

async function walkVault(
  root: string,
  visit: (item: WalkItem) => boolean | void,
  onLimit?: () => void,
  withDates = true,
): Promise<void> {
  const queue = [root]
  let index = 0
  let seen = 0
  while (index < queue.length) {
    const directory = queue[index]
    index += 1
    if (!directory) continue
    let dirents: Dirent[]
    try {
      dirents = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      if (seen >= WALK_LIMIT) {
        onLimit?.()
        return
      }
      if (dirent.name === '.' || dirent.name === '..') continue
      if (dirent.isSymbolicLink()) continue
      const absolute = join(directory, dirent.name)
      const relativePath = toRelative(root, absolute)
      if (dirent.isDirectory()) {
        if (isSkippedDirectoryName(dirent.name)) continue
        seen += 1
        if (visit({ name: dirent.name, relativePath, kind: 'directory', modifiedAtMs: null }) === false) return
        queue.push(absolute)
        continue
      }
      if (!dirent.isFile()) continue
      seen += 1
      const kind: ListedKind = isMarkdownName(dirent.name) ? 'note' : 'file'
      let modifiedAtMs: number | null = null
      if (kind === 'note' && withDates) {
        try {
          const stat = await lstat(absolute)
          if (stat.isSymbolicLink() || !stat.isFile()) continue
          modifiedAtMs = stat.mtimeMs
        } catch {
          continue
        }
      }
      if (visit({ name: dirent.name, relativePath, kind, modifiedAtMs }) === false) return
    }
  }
}

function describeDirent(parent: string, dirent: Dirent): ListedEntry | null {
  if (dirent.name === '.' || dirent.name === '..') return null
  if (dirent.isSymbolicLink()) return null
  if (dirent.isDirectory()) {
    if (isSkippedDirectoryName(dirent.name)) return null
    return { name: dirent.name, relativePath: joinRelative(parent, dirent.name), kind: 'directory' }
  }
  if (!dirent.isFile()) return null
  return {
    name: dirent.name,
    relativePath: joinRelative(parent, dirent.name),
    kind: isMarkdownName(dirent.name) ? 'note' : 'file',
  }
}

function joinRelative(parent: string, name: string): string {
  const base = parent.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  return base.length === 0 ? name : `${base}/${name}`
}

function toRelative(root: string, absolute: string): string {
  return relative(root, absolute).split(sep).join('/')
}

function compareEntries(left: ListedEntry, right: ListedEntry): number {
  const rank = (kind: ListedKind): number => (kind === 'directory' ? 0 : kind === 'note' ? 1 : 2)
  const byKind = rank(left.kind) - rank(right.kind)
  if (byKind !== 0) return byKind
  const byName = left.name.localeCompare(right.name, 'en', { sensitivity: 'base', numeric: true })
  if (byName !== 0) return byName
  if (left.name < right.name) return -1
  if (left.name > right.name) return 1
  if (left.relativePath < right.relativePath) return -1
  if (left.relativePath > right.relativePath) return 1
  return 0
}

function isMarkdownName(name: string): boolean {
  return name.toLowerCase().endsWith('.md')
}

function statName(absolute: string): string {
  const parts = absolute.split(sep)
  return parts[parts.length - 1] ?? absolute
}

function numberSize(size: number | bigint): number {
  const value = typeof size === 'bigint' ? Number(size) : size
  if (!Number.isSafeInteger(value) || value < 0) return 0
  return value
}
