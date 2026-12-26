import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { sha256 } from '../domain/revision'
import { readFileRevision, type FileRevision } from '../domain/revision'
import { resolveVaultRelative } from '../domain/vault-tree'
import type { RevisionStamp } from '../shared/tasks'

const MAX_BYTES = 1_000_000

export interface ScratchFile {
  relativePath: string
  text: string
  hash: string
  revision: RevisionStamp | null
}

export function prepareScratch(input: {
  vaultRoot: string
  scratchRoot: string
  paths: readonly string[]
  taskTitle: string
  taskBody: string
  instructions: string
}): { ok: true; scratch: string; files: ScratchFile[] } | { ok: false; message: string } {
  mkdirSync(input.scratchRoot, { recursive: true })
  const files: ScratchFile[] = []
  for (const relativePath of input.paths) {
    let absolute: string
    try {
      absolute = resolveVaultRelative(input.vaultRoot, relativePath)
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'That file stays outside the folder.' }
    }
    let stat
    try {
      stat = lstatSync(absolute)
    } catch {
      return { ok: false, message: `${relativePath} is not in the folder.` }
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return { ok: false, message: `${relativePath} is not a file Karto can attach.` }
    }
    if (stat.size > MAX_BYTES) {
      return { ok: false, message: `${relativePath} is over 1 MB, so it was not attached.` }
    }
    const current = readFileRevision(absolute)
    if (!current) return { ok: false, message: `${relativePath} could not be read.` }
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(current.bytes)
    } catch {
      return { ok: false, message: `${relativePath} is not a text file, so it was not attached.` }
    }
    const destination = join(input.scratchRoot, ...relativePath.split('/'))
    mkdirSync(join(destination, '..'), { recursive: true })
    writeFileSync(destination, current.bytes)
    files.push({
      relativePath,
      text,
      hash: sha256(current.bytes),
      revision: toStamp(current.revision),
    })
  }
  const task = [
    `# ${input.taskTitle}`,
    '',
    input.taskBody.trim(),
    '',
    'Edit the attached files in this folder. Do not edit TASK.md.',
    'Karto shows the result to the user before anything is copied back.',
    input.instructions.trim().length > 0 ? `\nInstructions:\n${input.instructions.trim()}` : '',
    '',
  ].join('\n')
  writeFileSync(join(input.scratchRoot, 'TASK.md'), task)
  return { ok: true, scratch: input.scratchRoot, files }
}

export function readScratchChanges(scratch: string, originals: readonly ScratchFile[]): Array<{
  relativePath: string
  before: string
  after: string
  kind: 'update' | 'add' | 'delete'
  hash: string
  revision: RevisionStamp | null
}> {
  const found = new Map<string, string>()
  walk(scratch, scratch, found)
  const changes = []
  const originalByPath = new Map(originals.map((file) => [file.relativePath, file]))
  for (const [relativePath, text] of found) {
    if (relativePath === 'TASK.md') continue
    const original = originalByPath.get(relativePath)
    if (!original) {
      changes.push({ relativePath, before: '', after: text, kind: 'add' as const, hash: '', revision: null })
      continue
    }
    if (original.text !== text) {
      changes.push({
        relativePath,
        before: original.text,
        after: text,
        kind: 'update' as const,
        hash: original.hash,
        revision: original.revision,
      })
    }
  }
  for (const original of originals) {
    if (!found.has(original.relativePath)) {
      changes.push({
        relativePath: original.relativePath,
        before: original.text,
        after: '',
        kind: 'delete' as const,
        hash: original.hash,
        revision: original.revision,
      })
    }
  }
  return changes
}

function walk(root: string, directory: string, found: Map<string, string>): void {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === 'TASK.md' && directory === root) continue
    const absolute = join(directory, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      walk(root, absolute, found)
      continue
    }
    if (!entry.isFile()) continue
    const rel = relative(root, absolute).split(sep).join('/')
    if (rel.split('/').includes('..')) continue
    let bytes: Buffer
    try {
      bytes = readFileSync(absolute)
    } catch {
      continue
    }
    if (bytes.length > MAX_BYTES) continue
    try {
      found.set(rel, new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch {
      continue
    }
  }
}

function toStamp(revision: FileRevision): RevisionStamp {
  return { mtimeNs: revision.mtimeNs, size: revision.size, sha256: revision.sha256 }
}

export function eventKey(method: string, params: unknown): string {
  return createHash('sha256').update(method).update('\0').update(stable(params)).digest('hex').slice(0, 32)
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stable(item)).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}
