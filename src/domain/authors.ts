import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { sha256 } from './revision'

/**
 * Who wrote each version of a note: the person in Karto, or which agent. Karto notes it on every write it makes, by the
 * content's git blob id, so a copy Karto kept and a snapshot in the folder's history are both found by their bytes.
 * What another app wrote is not here: such a version has no name on it.
 */

export const YOU = 'You'
const LIMIT = 4 * 1024 * 1024

const fileOf = (supportDirectory: string, vaultRoot: string): string => join(supportDirectory, 'authors', `${sha256(Buffer.from(vaultRoot)).slice(0, 16)}.jsonl`)

/** The id git gives these bytes. */
export function blobId(bytes: Buffer): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
}

export function recordAuthor(supportDirectory: string, vaultRoot: string, path: string, bytes: Buffer, who: string, now = new Date()): void {
  try {
    const file = fileOf(supportDirectory, vaultRoot)
    mkdirSync(dirname(file), { recursive: true })
    try {
      // Kept small: the oldest half goes once it grows.
      if (statSync(file).size > LIMIT) {
        const lines = readFileSync(file, 'utf8').split('\n')
        writeFileSync(`${file}.tmp`, lines.slice(Math.floor(lines.length / 2)).join('\n'), { mode: 0o600 })
        renameSync(`${file}.tmp`, file)
      }
    } catch { /* not there yet */ }
    appendFileSync(file, `${JSON.stringify({ path, blob: blobId(bytes), who: who.slice(0, 120), at: now.toISOString() })}\n`, { mode: 0o600 })
  } catch {
    // Who wrote it is a nicety; the write itself stands.
  }
}

/** Who wrote the versions of notes that moved is written again under the new paths. */
export function movedAuthors(supportDirectory: string, vaultRoot: string, mapped: (path: string) => string): void {
  const file = fileOf(supportDirectory, vaultRoot)
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { return }
  const lines: string[] = []
  for (const line of text.split('\n')) {
    try {
      const entry = JSON.parse(line) as { path?: unknown }
      if (typeof entry.path === 'string' && mapped(entry.path) !== entry.path) lines.push(JSON.stringify({ ...entry, path: mapped(entry.path) }))
    } catch { /* a torn line */ }
  }
  if (lines.length > 0) appendFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 })
}

/** Authors of one note's versions, by blob id. The latest word on the same bytes wins. */
export function authorsOf(supportDirectory: string, vaultRoot: string, path: string): Map<string, string> {
  const found = new Map<string, string>()
  let text = ''
  try {
    text = readFileSync(fileOf(supportDirectory, vaultRoot), 'utf8')
  } catch {
    return found
  }
  for (const line of text.split('\n')) {
    if (!line.includes(path)) continue
    try {
      const entry = JSON.parse(line) as { path?: unknown; blob?: unknown; who?: unknown }
      if (entry.path === path && typeof entry.blob === 'string' && typeof entry.who === 'string') found.set(entry.blob, entry.who)
    } catch { /* a torn line */ }
  }
  return found
}
